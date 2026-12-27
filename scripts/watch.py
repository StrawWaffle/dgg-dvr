"""Quick checks between full updates, run by scripts/service.py once a minute.

- Destiny: destiny.gg's own /api/info/stream (one small request) says whether he is live,
  since when, and his YouTube stream's id; Kick's video list gives the recording Kick
  is writing as he streams (playable from the start, ~15 s behind live). Going live or
  offline, or that recording turning up, writes
  site/data/live-now.json (the hidden live page reads it) and publishes it
  (update.py --live). Going offline starts two watches:
    * Kick's recording: update.py --kick destiny every TRY_EVERY until it is on the
      site (Kick lists it a few minutes after the end), for up to TRY_FOR;
    * OmniBased's upload: the channel's feed every FEED_EVERY for up to FEED_FOR (a
      full update runs only once a new upload has its length, see upload_ready).
- Top embeds: the archive's /embeds (on the shared network, free) gives what chat is
  watching. A Kick channel in the top three is followed while it's live (Kick's
  livestream API every KICK_EVERY); its growing recording goes into live-now.json's
  "embeds" for the live page while chat has it up; the community shows' channels (src/lib/shows.json:
  ALWAYS) are followed chat or not, and listed while live whenever the title is the show's (anythingelse
  always, imreallyimportant only for The Blue Wave); when it goes offline, update.py --kick <channel> runs
  every TRY_EVERY until its recording is on the site, for up to TRY_FOR. The 6-hourly
  full update still looks for anything missed.
- Live chapters: while Destiny is live, the LWOD sheet's rows for his YouTube stream (the editors
  write them as he streams) every LWOD_EVERY; once he's ended, every LWOD_AFTER_EVERY for LWOD_AFTER,
  then every LWOD_LATE_EVERY up to LWOD_LATE, as many rows are only written the morning after. Kept in data/cache/live-chapters.json (not published:
  /now.json adds them, scripts/live_addon.py), so a stream doesn't commit and rebuild the site.

Everything here is cheap: about one request a minute to destiny.gg and the archive, one to
Kick per followed channel every few minutes, the feed every few minutes after a stream.
"""
import json
import os
import re
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime

from common import ROOT, kick_shows, load_json, show_title, title_date

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
LIVE_NOW = ROOT / "site" / "data" / "live-now.json"
KICK_VODS = ROOT / "site" / "data" / "kick-vods.json"
VODS = ROOT / "data" / "vods.json"
FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=UClt_id2lCH-wIFjiMWSMCWA"  # OmniBased

TOP = 3  # the top embeds that count, as on the site
KICK_EVERY = float(os.environ.get("KICK_EVERY_MIN", "3")) * 60
TRY_EVERY = float(os.environ.get("KICK_TRY_EVERY_MIN", "2")) * 60
TRY_FOR = float(os.environ.get("KICK_TRY_FOR_MIN", "60")) * 60
FEED_EVERY = float(os.environ.get("FEED_EVERY_MIN", "3")) * 60
FEED_FOR = float(os.environ.get("WATCH_HOURS", "12")) * 3600
LWOD_EVERY = float(os.environ.get("LWOD_EVERY_MIN", "5")) * 60
LWOD_AFTER = float(os.environ.get("LWOD_AFTER_HOURS", "6")) * 3600
LWOD_AFTER_EVERY = float(os.environ.get("LWOD_AFTER_EVERY_MIN", "15")) * 60
LWOD_LATE = float(os.environ.get("LWOD_LATE_HOURS", "24")) * 3600
LWOD_LATE_EVERY = float(os.environ.get("LWOD_LATE_EVERY_MIN", "30")) * 60
LIVE_CHAPTERS = ROOT / "data" / "cache" / "live-chapters.json"
FORGET = 12 * 3600  # a followed channel nobody embedded for this long is dropped
EMBED_GONE = 30 * 60  # a live embed leaves the live page once it's been out of the top three this long
# Followed whether or not chat has it up: the community shows' channels, which get their own LIVE buttons.
SHOWS = kick_shows()
ALWAYS = tuple(sorted(SHOWS))


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), "watch:", *a, flush=True)


def fetch(url, accept="application/json"):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept, "Accept-Language": "en"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def unix(s):
    return int(datetime.fromisoformat(s.replace("Z", "+00:00").replace("+0000", "+00:00")).timestamp()) if s else None


def destiny_now():
    """{live, start, kick_start, youtube, youtube_start, title} from destiny.gg, or None when it can't say."""
    streams = json.loads(fetch("https://www.destiny.gg/api/info/stream"))["data"]["streams"]
    k, y = streams.get("kick") or {}, streams.get("youtube") or {}
    if not (k.get("live") or y.get("live")):
        return {"live": False}
    starts = [unix(s.get("started_at")) for s in (k, y) if s.get("live") and s.get("started_at")]
    return {"live": True, "start": min(starts) if starts else None,
            "kick_start": unix(k.get("started_at")) if k.get("live") else None,
            "youtube": y.get("id") if y.get("live") else None,
            "youtube_start": unix(y.get("started_at")) if y.get("live") else None,
            "title": k.get("status_text") or y.get("status_text") or ""}


def kick_live(channel):
    """(live, title) from Kick's livestream API: live True or False, or None when Kick didn't answer."""
    try:
        data = json.loads(fetch(f"https://kick.com/api/v2/channels/{channel}/livestream")).get("data")
        return bool(data), (data or {}).get("session_title") or ""
    except urllib.error.HTTPError as e:
        return (False if e.code == 404 else None), ""
    except (urllib.error.URLError, TimeoutError, ValueError):
        return None, ""


def is_show(channel, title):
    """True when a live stream of `channel` counts as its community show now (see ALWAYS)."""
    return channel in SHOWS and show_title(SHOWS[channel], title)


def top_kick_embeds():
    """The Kick channels among chat's top three embeds right now (not Destiny's own)."""
    import archive
    now = int(time.time())
    changes, _ = archive.embeds(now - 3600, now)
    if not changes:
        return []
    embeds = [e for e in changes[-1]["embeds"] if "destiny" not in (str(e.get("id")).lower(), str(e.get("title") or "").lower())]
    embeds.sort(key=lambda e: -(e.get("count") or 0))
    return [str(e["id"]).lower() for e in embeds[:TOP] if e.get("platform") == "kick" and e.get("id")]


def has_recording(channel, after):
    """True when the site's Kick list has a recording of channel's that ended after `after`."""
    return any(r[0] == channel and r[2] > after for r in load_json(KICK_VODS, []))


def upload_ready():
    """True when OmniBased's feed has an upload the index lacks and YouTube gives its length
    (a fresh upload says 0 while it's still processing)."""
    have = {v["youtube"] for v in load_json(VODS, [])}
    feed = ET.fromstring(fetch(FEED, accept="application/xml"))
    ns = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015"}
    for e in feed.findall("a:entry", ns):
        vid, title = e.find("yt:videoId", ns).text, e.find("a:title", ns).text
        if vid in have or not title_date(title):
            continue
        page = fetch(f"https://www.youtube.com/watch?v={vid}", accept="text/html").decode("utf8", "replace")
        m = re.search(r'"lengthSeconds":"(\d+)"', page)
        if m and int(m[1]) > 0:
            log("new upload ready:", vid, title[:60])
            return True
    return False


class Watcher:
    """One tick a minute. run(args, why) runs update.py with those args (the service's lock);
    full(why) runs a full update."""

    def __init__(self, run, full):
        self.run, self.full = run, full
        saved = load_json(LIVE_NOW, {"live": False})
        self.destiny = {k: v for k, v in saved.items() if k not in ("embeds", "checked")}
        # The live embeds the file lists are picked up again, so a restart doesn't leave them listed
        # for good: each is checked on the next tick and dropped (its recording looked for) once offline.
        now = time.time()
        self.live_embeds = {e["channel"]: e for e in saved.get("embeds") or [] if e.get("channel")}
        self.followed = {ch: {"since": e.get("start") or now, "seen": now, "live": True, "checked": 0}
                         for ch, e in self.live_embeds.items()}  # channel -> {since, seen, live, checked, rec_tried}
        self.looking = {}   # channel -> {after, until, tried}
        self.feed_until = 0
        self.feed_checked = 0
        self.lwod_checked = 0
        self.status = {}

    def offline(self, why):
        """Destiny's stream ended (from destiny.gg, or the archive's webhook)."""
        start = self.destiny.get("kick_start") or self.destiny.get("start") or time.time() - 60
        self.looking["destiny"] = {"after": start, "until": time.time() + TRY_FOR, "tried": 0}
        self.feed_until = time.time() + FEED_FOR
        log("Destiny offline (" + why + "): looking for Kick's recording and the upload")

    def tick(self):
        now = time.time()
        for name, fn in (("destiny", self.check_destiny), ("embeds", self.check_embeds), ("kick", self.check_followed),
                         ("recordings", self.check_recordings), ("upload", self.check_upload), ("lwod", self.check_lwod)):
            try:
                fn(now)
            except Exception as e:
                log(f"{name} check failed:", repr(e)[:200])
        self.status = {"destiny": self.destiny, "followed": sorted(self.followed), "live_embeds": sorted(self.live_embeds), "looking": sorted(self.looking),
                       "upload_watch_until": self.feed_until or None}

    def check_destiny(self, now):
        d = destiny_now()
        was = self.destiny.get("live")
        # Kick's recording of the stream going on: looked for each minute until found.
        if d["live"] and was and not self.destiny.get("kick_src"):
            import kick_vods
            rec = kick_vods.live_recording("destiny")
            if rec and rec["src"]:
                self.destiny.update(kick_src=rec["src"], kick_id=rec["id"], kick_start=rec["start"])
                log("Kick's recording of the live stream:", rec["id"])
                self.save(now)
                return
        # A change is going live, going offline, or (while live) a new YouTube stream id; a
        # YouTube id that drops out for a minute isn't one.
        if d["live"] == bool(was) and not (d["live"] and d.get("youtube") and d["youtube"] != self.destiny.get("youtube")):
            return
        if not d["live"] and was:
            d = {**self.destiny, "live": False, "ended": int(now)}
            self.destiny = d
            self.offline("destiny.gg")
        else:
            # Still the same stream (a new YouTube id): keep Kick's recording.
            keep = {k: self.destiny[k] for k in ("kick_src", "kick_id", "kick_start") if was and self.destiny.get(k)}
            self.destiny = {**d, **keep}
            log("Destiny live since", d.get("start"), "YouTube", d.get("youtube"))
        self.save(now)

    def save(self, now):
        embeds = sorted(self.live_embeds.values(), key=lambda e: e["channel"])
        LIVE_NOW.write_text(json.dumps({**self.destiny, "embeds": embeds, "checked": int(now)}, indent=1), encoding="utf8")
        self.run(["--live"], "live state changed")

    def check_embeds(self, now):
        import archive
        if not archive.available():
            return
        for ch in top_kick_embeds():
            f = self.followed.setdefault(ch, {"since": now, "seen": now, "live": None, "checked": 0})
            f["seen"] = now
        for ch, f in list(self.followed.items()):
            if now - f["seen"] > FORGET and ch not in ALWAYS:
                del self.followed[ch]
        # The live page lists a top embed's growing recording while chat still has it up.
        gone = [ch for ch in self.live_embeds if ch not in self.followed or now - self.followed[ch]["seen"] > EMBED_GONE]
        for ch in gone:
            del self.live_embeds[ch]
        if gone:
            self.save(now)

    def check_followed(self, now):
        changed = False
        for ch in ALWAYS:
            self.followed.setdefault(ch, {"since": now, "seen": 0, "live": None, "checked": 0})
        for ch, f in list(self.followed.items()):
            if now - f["checked"] < KICK_EVERY:
                continue
            live, title = kick_live(ch)
            f["checked"] = now
            if live is None:
                continue
            if live:
                if not f["live"]:
                    f["since"] = now
                    f.pop("show", None)
                f["live"] = True
                if is_show(ch, title):  # the show is on: listed as if chat had it up
                    f["seen"] = now
                    f["show"] = True
                rec = self.live_embeds.get(ch)
                if rec and title and rec.get("title") != title:  # a new title (the show may start or end with it)
                    rec["title"] = title
                    changed = True
                # Kick's recording of it so far, for the live page (looked for every KICK_EVERY until found).
                if ch not in self.live_embeds and now - f["seen"] < EMBED_GONE:
                    import kick_vods
                    rec = kick_vods.live_recording(ch)
                    if rec and rec["src"]:
                        self.live_embeds[ch] = {"channel": ch, "src": rec["src"], "start": rec["start"], "title": title or rec["title"]}
                        log(ch, "live recording found")
                        changed = True
                continue
            if self.live_embeds.pop(ch, None):
                changed = True
            if ch in ALWAYS:  # stays followed, checked every KICK_EVERY
                if f["live"]:
                    log(ch, "went offline")
                    # Its recording is listed if it was the show's or chat had it up (scripts/kick_vods.py).
                    if f.get("show") or now - f["seen"] < FORGET:
                        self.looking[ch] = {"after": f["since"], "until": now + TRY_FOR, "tried": 0}
                f["live"] = False
                f.pop("show", None)
                continue
            if f["live"]:  # was live while we followed it: its recording should be on Kick soon
                log(ch, "went offline")
                self.looking[ch] = {"after": f["since"], "until": now + TRY_FOR, "tried": 0}
                del self.followed[ch]
            else:  # embedded while offline (an old VOD, a dead embed): nothing to wait for
                del self.followed[ch]
        if changed:
            self.save(now)

    def check_recordings(self, now):
        for ch, w in list(self.looking.items()):
            if has_recording(ch, w["after"]):
                log(ch, "recording is on the site")
                del self.looking[ch]
            elif now > w["until"]:
                log(ch, "no recording yet; the next full update will look again")
                del self.looking[ch]
        due = [ch for ch, w in self.looking.items() if now - w["tried"] >= TRY_EVERY]
        if not due:
            return
        for ch in due:
            self.looking[ch]["tried"] = now
        self.run(["--kick", ",".join(sorted(due))], "Kick recordings: " + ", ".join(sorted(due)))
        for ch in due:
            if ch in self.looking and has_recording(ch, self.looking[ch]["after"]):
                log(ch, "recording is on the site")
                del self.looking[ch]

    def check_lwod(self, now):
        """The sheet's rows for Destiny's YouTube stream, while he's live and for a while after."""
        d = self.destiny
        if not d.get("youtube"):
            return
        if d.get("live"):
            every = LWOD_EVERY
        elif d.get("ended") and now - d["ended"] < LWOD_AFTER:
            every = LWOD_AFTER_EVERY
        elif d.get("ended") and now - d["ended"] < LWOD_LATE:
            every = LWOD_LATE_EVERY
        else:
            return
        if now - self.lwod_checked < every:
            return
        self.lwod_checked = now
        import lwod_sheet
        got = lwod_sheet.live_rows(d["youtube"], d.get("youtube_start") or d.get("start"), bool(d.get("live")), now, d.get("kick_id"))
        rows, sheet = got["chapters"], got["sheet"]
        try:
            old = load_json(LIVE_CHAPTERS, {})
        except ValueError:
            old = {}
        if old.get("youtube") != d["youtube"] or old.get("chapters") != rows or (old.get("sheet") or {}).get("link") != (sheet or {}).get("link"):
            log("LWOD sheet:", len(rows), "chapters for", d["youtube"], f"(linked as {sheet['link']})" if sheet else "(no block matches)")
        LIVE_CHAPTERS.parent.mkdir(parents=True, exist_ok=True)
        tmp = LIVE_CHAPTERS.with_suffix(".tmp")  # /now.json reads it from another thread
        tmp.write_text(json.dumps({"youtube": d["youtube"], "chapters": rows, "sheet": sheet, "checked": int(now)},
                                  ensure_ascii=False, separators=(",", ":")), encoding="utf8")
        os.replace(tmp, LIVE_CHAPTERS)

    def check_upload(self, now):
        if not self.feed_until:
            return
        if now > self.feed_until:
            log("upload watch ended without a new upload")
            self.feed_until = 0
            return
        if now - self.feed_checked < FEED_EVERY:
            return
        self.feed_checked = now
        if upload_ready():
            self.full("new upload")
            if not upload_ready():
                self.feed_until = 0
