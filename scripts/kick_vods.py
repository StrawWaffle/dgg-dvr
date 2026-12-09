"""site/data/kick-vods.json: Kick recordings of what chat embedded, while Kick keeps them.

    python -I scripts/kick_vods.py

Also every recording of the channels in CHANNELS: the community shows' (src/lib/shows.json:
anythingelse in full, imreallyimportant's only when titled The Blue Wave; listed on the overview) and
Destiny's own (the player plays a stream from Kick's copy, rather than OmniBased's YouTube upload,
while Kick keeps it).

For every Kick embed in site/data/embeds.json from the last 30 days (top, 2nd and 3rd), the channel's
video list (kick.com/<channel>/videos, one page per channel, newest ~30 recordings)
gives each recording's go-live, length and expiry; a recording that was live during the
embed is the one chat watched. Its own page then gives the playlist (the VideoObject's
contentUrl on stream.kick.com, which any site may play). Kick deletes recordings 30 days
after go-live, so entries are dropped at original_expires_at.

`--only a,b` reads just those channels' lists (the service's quick look when a stream ends).

Writes [[channel, start, end, expires, playlist, title, thumbnail], ...] (unix seconds, channel in
lower case), newest first. The thumbnail is the list's signed web.kick.com link (its token
carries no expiry; Kick serves it to any site). The overview matches an embed block to these by channel and
time. Known recordings are kept in data/cache/kick-vods.json, so each page is read once.
An embed of an old VOD (nothing live then) or a channel that hides its recordings simply
gets no entry.
"""
import json
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, kick_shows, load_json, show_title

EMBEDS = ROOT / "site" / "data" / "embeds.json"
OUT = ROOT / "site" / "data" / "kick-vods.json"
KNOWN = ROOT / "data" / "cache" / "kick-vods.json"
KEEP = 30 * 86400
# Channels listed in full, embedded or not: destiny for the player's SOURCE key, and the community
# shows' channels (src/lib/shows.json) for the overview's channel menu. A show with a title pattern
# (The Blue Wave on imreallyimportant's) lists only the recordings whose title matches it.
SHOWS = kick_shows()
CHANNELS = sorted(SHOWS) + ["destiny"]


def counts(channel, title):
    """True when a recording of `channel` titled `title` is one of its show's (or the channel has no show)."""
    return channel not in SHOWS or show_title(SHOWS[channel], title)
PACE = 3.0
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
_last = [0.0]


def page(url):
    wait = _last[0] + PACE - time.time()
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html", "Accept-Language": "en"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read().decode("utf8", "replace")
    finally:
        _last[0] = time.time()


def unix(s):
    return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())


def flight(html):
    """The page's data, which Next.js streams as JSON strings in self.__next_f.push([1, "..."])."""
    return "".join(json.loads(m) for m in re.findall(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)', html))


def recordings(channel):
    """[{id, start, end, expires, title}] from the channel's video list."""
    text = flight(page(f"https://kick.com/{channel}/videos"))
    out, dec = [], json.JSONDecoder()
    for m in re.finditer(r'\{"caption_language_codes"', text):
        try:
            v, _ = dec.raw_decode(text, m.start())
        except ValueError:
            continue
        if not (v.get("id") and v.get("start_time") and v.get("duration")) or v.get("is_live"):
            continue
        start = unix(v["start_time"])
        out.append({"id": v["id"], "start": start, "end": start + int(v["duration"]),
                    "expires": unix(v["original_expires_at"]) if v.get("original_expires_at") else start + KEEP,
                    "title": v.get("title") or "", "thumb": (v.get("thumbnail") or {}).get("src") or ""})
    return out


def live_recording(channel):
    """The recording Kick is making of the stream that's live now, {id, start, title, src}, or None.
    Kick writes it as the stream goes (an EVENT playlist, 0-15 s behind live), so it can be
    played from the start while the stream is still on. Asked the way Kick's own player asks
    (as destinygg/kickstiny does): the channel's info gives the live stream's vod_id, and the
    playback API gives that recording as its "dvr" stream. If that fails, the video list and the
    recording's page (as for finished ones)."""
    try:
        info = json.loads(api(f"https://kick.com/api/v2/channels/{channel}/info"))
        live = info.get("livestream") or {}
        if not live.get("vod_id"):
            return None
        body = json.dumps({"video_player": {"player": {}}, "video_session": {}, "user_session": {}}).encode()
        dvr = (json.loads(api(f"https://web.kick.com/api/v1/stream/{live['vod_id']}/playback", body)).get("playback_url") or {}).get("dvr")
        if dvr:
            # The same recording's ordinary playlist, as finished recordings' pages give it.
            src = re.sub(r"/media/hls/[^/]+\.m3u8.*$", "/media/hls/master.m3u8", dvr)
            return {"id": live["vod_id"], "start": unix(live["start_time"].replace(" ", "T") + "Z"),
                    "title": live.get("session_title") or "", "src": src}
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError) as e:
        print(f"{channel}: playback API failed ({e}); trying the video list")
    text = flight(page(f"https://kick.com/{channel}/videos"))
    dec = json.JSONDecoder()
    for m in re.finditer(r'\{"caption_language_codes"', text):
        try:
            v, _ = dec.raw_decode(text, m.start())
        except ValueError:
            continue
        if v.get("is_live") and v.get("id") and v.get("start_time"):
            src = playlist(channel, v["id"])
            return {"id": v["id"], "start": unix(v["start_time"]), "title": v.get("title") or "", "src": src} if src else None
    return None


def api(url, body=None):
    """Kick's JSON API (a POST when there's a body), paced like the pages."""
    wait = _last[0] + PACE - time.time()
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, data=body, headers={"User-Agent": UA, "Accept": "application/json",
                                                          **({"Content-Type": "application/json"} if body else {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read()
    finally:
        _last[0] = time.time()


def playlist(channel, vid):
    """The recording's HLS playlist, from the VideoObject on its page."""
    html = page(f"https://kick.com/{channel}/videos/{vid}")
    for block in re.findall(r'<script type="application/ld\+json"[^>]*>(.*?)</script>', html, re.S):
        try:
            data = json.loads(block)
        except ValueError:
            continue
        for d in [data] + list(data.get("@graph", []) if isinstance(data, dict) else []):
            if isinstance(d, dict) and d.get("@type") == "VideoObject" and ".m3u8" in (d.get("contentUrl") or ""):
                return d["contentUrl"]
    m = re.search(r'https://stream\.kick\.com/[^"\s]+?master\.m3u8', html)
    return m[0] if m else None


def main():
    # --only a,b: just these channels (the service's quick look after a stream ends).
    only = set(sys.argv[sys.argv.index("--only") + 1].lower().split(",")) if "--only" in sys.argv else None
    now = int(time.time())
    known = load_json(KNOWN, {})
    for ch, start, end, expires, src, title, *thumb in load_json(OUT, []):  # the published list, if the cache was lost
        if not any(v["src"] == src for v in known.values()):
            known[src] = {"id": src, "start": start, "end": end, "expires": expires, "title": title, "channel": ch, "src": src,
                          "thumb": thumb[0] if thumb else ""}
    known = {k: v for k, v in known.items() if v["expires"] > now}
    embeds = [e[:4] for e in load_json(EMBEDS, []) if e[2] == "kick" and e[1] > now - KEEP]  # every rank
    wanted = {}
    for a0, e0, _, name in embeds:
        wanted.setdefault(name.lower(), []).append((a0, e0))
    found = 0
    lists = {}

    def listed(channel):
        """The channel's video list, read once per run; known recordings get their thumbnails from it."""
        if channel not in lists:
            lists[channel] = recordings(channel)
            for r in lists[channel]:
                for v in known.values():
                    if v["channel"] == channel and v["start"] == r["start"] and r["thumb"]:
                        v["thumb"] = r["thumb"]
            for v in known.values():  # past the list's end: asked once, none to be had
                if v["channel"] == channel:
                    v.setdefault("thumb", "")
        return lists[channel]
    for channel in CHANNELS:
        if only is not None and channel not in only:
            continue
        try:
            recs = listed(channel)
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            print(f"{channel}: video list failed ({e})")
            continue
        for r in recs:
            if r["id"] in known or any(v["channel"] == channel and v["start"] == r["start"] for v in known.values()) or r["expires"] <= now:
                continue
            if not counts(channel, r["title"]) and not any(r["start"] < e and r["end"] > a for a, e in wanted.get(channel, [])):
                continue  # not the show's, and chat didn't have it up: not wanted
            try:
                src = playlist(channel, r["id"])
            except (urllib.error.URLError, TimeoutError) as e:
                print(f"{channel} {r['id']}: page failed ({e})")
                continue
            if src:
                known[r["id"]] = {**r, "channel": channel, "src": src}
                found += 1
    for channel, spans in sorted(wanted.items()):
        if channel in CHANNELS or (only is not None and channel not in only):
            continue  # its list is read above, or not asked for this time
        have = [v for v in known.values() if v["channel"] == channel]
        missing = [s for s in spans if not any(v["start"] < s[1] and v["end"] > s[0] for v in have)]
        # Recordings found before thumbnails were kept: read the list once more for them.
        if not missing and all("thumb" in v for v in have):
            continue
        try:
            recs = listed(channel)
        except (urllib.error.URLError, TimeoutError, ValueError) as e:
            print(f"{channel}: video list failed ({e})")
            continue
        for r in recs:
            if r["id"] in known or any(v["channel"] == channel and v["start"] == r["start"] for v in known.values()) or r["expires"] <= now or not any(r["start"] < e and r["end"] > a for a, e in missing):
                continue
            try:
                src = playlist(channel, r["id"])
            except (urllib.error.URLError, TimeoutError) as e:
                print(f"{channel} {r['id']}: page failed ({e})")
                continue
            if src:
                known[r["id"]] = {**r, "channel": channel, "src": src}
                found += 1
    KNOWN.parent.mkdir(parents=True, exist_ok=True)
    KNOWN.write_text(json.dumps(known, indent=1), encoding="utf8")
    # Recordings that some embed points at, and every one of the listed channels' (a show's only).
    used = [v for v in known.values() if (v["channel"] in CHANNELS and counts(v["channel"], v["title"])) or any(v["channel"] == n.lower() and v["start"] < e and v["end"] > a
                                             for a, e, p, n in embeds if p == "kick")]
    used.sort(key=lambda v: -v["start"])
    OUT.write_text(json.dumps([[v["channel"], v["start"], v["end"], v["expires"], v["src"], v["title"], v.get("thumb", "")] for v in used],
                              separators=(",", ":"), ensure_ascii=False), encoding="utf8")
    covered = sum(1 for a, e, p, n in embeds if any(v["channel"] == n.lower() and v["start"] < e and v["end"] > a for v in used))
    print(f"kick vods: {found} new, {len(used)} listed; {covered} of {len(embeds)} Kick embeds in the last 30 days have one")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf8")
    main()
