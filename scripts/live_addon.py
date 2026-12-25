"""DGG Live: a second Stremio / Nuvio addon, served by the home server (the static one on Pages
holds the streams archive). It lists what destiny.gg's chat is watching right now, as the
archive recorded it from the site's live socket, most watched first, with Destiny on top while
he's live. Everything is answered on request, so it's never behind.

    /live/manifest.json, /live/catalog/movie/dgglive.json,
    /live/meta/movie/<id>.json, /live/stream/movie/<id>.json      the addon
    /twitch/<channel>.m3u8, /rumble/<id>.m3u8, /angelthump/<channel>.m3u8
                                                                  302 to the stream, looked up on play
    /twitch/<channel>.jpg, /rumble/<id>.jpg                       302 to its current picture
    /now.json                                                     the overview's live data (now())

Kick has its own routes (kick_live.py). YouTube plays by id in the apps, so it needs none. The
lookups are Glorp's (shared/.../video/Resolver.kt, Rumble.kt, AngelThump.kt): Twitch's web player
token and usher, Rumble's embed player, AngelThump's token. Only embeds chat has up are answered,
and each lookup is kept LOOKUP_S, however many people press play. Embeds the apps can't play
(Facebook, Vimeo, clips, VODs) are listed with a link to destiny.gg's bigscreen.
"""
import json
import os
import random
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import archive
import kick_live
from common import ROOT, load_json

LIST_S = float(os.environ.get("LIVE_LIST_S", "30"))      # chat's embeds, asked of the archive at most this often
LOOKUP_S = float(os.environ.get("LIVE_LOOKUP_S", "120"))  # a stream's address, kept this long
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
APP_UA = "Glorp (+https://github.com/StrawWaffle/glorp)"  # Rumble challenges browser-looking requests, not this
TWITCH_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko"  # twitch.tv's public web client id
TWITCH_QUERY = (
    "query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!) "
    "{ streamPlaybackAccessToken(channelName: $login, params: {platform: \"web\", playerBackend: \"mediaplayer\", playerType: $playerType}) "
    "@include(if: $isLive) { value signature __typename } "
    "videoPlaybackAccessToken(id: $vodID, params: {platform: \"web\", playerBackend: \"mediaplayer\", playerType: $playerType}) "
    "@include(if: $isVod) { value signature __typename } }")
AT_PLAYER_ID = "SwnpX0RnA99YdRj0SPqs"  # AngelThump's web player's public id
PLATFORMS = {"youtube": "YouTube", "kick": "Kick", "twitch": "Twitch", "rumble": "Rumble", "angelthump": "AngelThump",
             "linkers": "Linkers", "facebook": "Facebook", "vimeo": "Vimeo"}
# A picture for embeds whose platform has none (Linkers), or an unknown one: the platform's name, dot-matrix.
POSTERS = "https://strawwaffle.dev/dgg-dvr/icons/live"
PAGES = "https://strawwaffle.dev/dgg-dvr/stremio"  # the archive's static files (scripts/stremio.mjs)
ARCHIVE_S = float(os.environ.get("ARCHIVE_PROXY_S", "300"))
ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
LOGO = "https://strawwaffle.dev/dgg-dvr/icons/stremio-logo.png"
PREFIX = "dgglive"
# Kick's recording as it is: from the start on any player, but it stops where it caught up (Kick marks it
# finished while it grows). For Stremio on a computer, which can't seek back in "Kick with rewind".
FROM_START = "Kick from the start (stops where it caught up)"

lock = threading.Lock()
listed = {"at": 0, "embeds": []}
looked = {}  # (platform, id) -> (when, {"m3u8", "jpg"} or None)
status = {"lists": 0, "lookups": 0, "plays": 0}


def http(url, data=None, headers=None):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.read()


def embeds():
    """[{platform, id, title, count}] chat has up now, most watched first, Destiny's own left out."""
    with lock:
        if time.time() - listed["at"] < LIST_S:
            return listed["embeds"]
        status["lists"] += 1
        now = int(time.time())
        try:
            changes, _ = archive.embeds(now - 2 * 86400, now)
        except Exception as e:
            print(time.strftime("%Y-%m-%d %H:%M:%S"), "live addon: archive", repr(e)[:200], flush=True)
            return listed["embeds"]
        out = []
        for e in (changes[-1]["embeds"] if changes else []):
            p, i = str(e.get("platform") or ""), str(e.get("id") or "")
            if not p or not i or "destiny" in (i.lower(), str(e.get("title") or "").lower()):
                continue
            out.append({"platform": p, "id": i, "title": e.get("title") or "", "count": e.get("count") or 0})
        out.sort(key=lambda e: -e["count"])
        listed.update(at=time.time(), embeds=out)
        return out


def up(platform, id_):
    return any(e["platform"] == platform and e["id"].lower() == id_.lower() for e in embeds())


# --- Looking streams up (each returns {"m3u8": url, "jpg": url or None} or None when offline) ---

def twitch(channel):
    login = channel.lower()
    body = json.dumps({"operationName": "PlaybackAccessToken_Template", "query": TWITCH_QUERY,
                       "variables": {"isLive": True, "login": login, "isVod": False, "vodID": "", "playerType": "embed"}}).encode()
    data = json.loads(http("https://gql.twitch.tv/gql", body, {"Client-ID": TWITCH_CLIENT_ID, "Content-Type": "text/plain"}))
    token = ((data.get("data") or {}).get("streamPlaybackAccessToken")) or None
    if not token:
        return None
    q = urllib.parse.urlencode({"sig": token["signature"], "token": token["value"], "allow_source": "true",
                                "allow_audio_only": "true", "playlist_include_framerate": "true", "player": "twitchweb",
                                "p": str(random.randint(0, 9_999_999))})
    url = f"https://usher.ttvnw.net/api/channel/hls/{urllib.parse.quote(login)}.m3u8?{q}"
    try:
        http(url)  # usher answers 404 for a channel that isn't live
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    return {"m3u8": url, "jpg": f"https://static-cdn.jtvnw.net/previews-ttv/live_user_{login}-640x360.jpg"}


def rumble(vid):
    if not re.fullmatch(r"v[a-z0-9]{3,12}", vid):
        return None
    v = json.loads(http(f"https://rumble.com/embedJS/u3/?request=video&ver=2&v={vid}", headers={"User-Agent": APP_UA, "Accept": "application/json"}))
    if not isinstance(v, dict):
        return None
    hls = ((v.get("ua") or {}).get("hls") or {}).get("auto") or ((v.get("u") or {}).get("hls")) or {}
    url = hls.get("url") if isinstance(hls, dict) else None
    if not (url and url.startswith("https://")):
        mp4 = ((v.get("u") or {}).get("mp4") or {}).get("url")
        url = mp4 if mp4 and mp4.startswith("https://") else None
    # A live stream's live-hls-dvr playlist keeps its whole past: players that seek in live HLS rewind.
    return {"m3u8": url, "jpg": v.get("i") if str(v.get("i") or "").startswith("https://") else None} if url else None


def angelthump(channel):
    streams = json.loads(http(f"https://api.angelthump.com/v3/streams?username={urllib.parse.quote(channel)}", headers={"User-Agent": APP_UA}))
    live = next((s for s in streams if s.get("type") == "live"), None)
    if not live:
        return None
    token = json.loads(http(f"https://vigor.angelthump.com/{urllib.parse.quote(channel)}/token", b'{"patreon":false}',
                            {"User-Agent": APP_UA, "Identifier": AT_PLAYER_ID, "Content-Type": "application/json"})).get("token")
    if not token:
        return None
    master = http(f"https://vigor.angelthump.com/hls/{urllib.parse.quote(channel)}.m3u8?token={urllib.parse.quote(token)}",
                  headers={"User-Agent": APP_UA}).decode("utf8", "replace")
    media = next((l.strip() for l in master.splitlines() if l.strip().startswith("https://") and l.strip().endswith(".m3u8")), None)
    return {"m3u8": media, "jpg": live.get("thumbnail_url")} if media else None


def linkers(channel):
    """Linkers Streaming as its page does it (Glorp's LinkersStream): one public HLS playlist per broadcast."""
    body = json.loads(http(f"https://linkers.ooo/streaming/api/v1/bootstrap?channel={urllib.parse.quote(channel)}",
                           headers={"User-Agent": APP_UA, "Accept": "application/json"}))
    c = body.get("channel") or {}
    if str(c.get("slug") or "").lower() != channel.lower():  # asked for one it lacks, it answers with its featured one
        return None
    pb = c.get("playback") or {}
    url = pb.get("url") if pb.get("protocol") == "hls" and str(pb.get("url") or "").startswith("https://") else None
    return {"m3u8": url, "jpg": None} if url and c.get("state") in ("live", "reconnecting") else None


LOOKUPS = {"twitch": twitch, "rumble": rumble, "angelthump": angelthump, "linkers": linkers}


def lookup(platform, id_):
    key = (platform, id_.lower())
    hit = looked.get(key)
    if hit and time.time() - hit[0] < LOOKUP_S:
        return hit[1]
    status["lookups"] += 1
    found = LOOKUPS[platform](id_)
    looked[key] = (time.time(), found)
    for k in [k for k, v in looked.items() if time.time() - v[0] > 600]:
        looked.pop(k, None)
    return found


# --- The addon ---

def item_id(platform, id_):
    return f"{PREFIX}.{platform}.{id_}"


def parse_id(item):
    m = re.fullmatch(rf"{PREFIX}\.([a-z-]+)\.([A-Za-z0-9_-]{{1,64}})", item)
    return (m[1], m[2]) if m else (None, None)


def items(base):
    """The catalog: Destiny while he's live, then chat's embeds."""
    out = []
    live = kick_live.live_now()
    if live.get("live"):
        poster = f"{base}/kick/destiny.jpg"
        out.append({"id": item_id("destiny", "live"), "type": "movie", "name": live.get("title") or "Destiny",
                    "poster": poster, "background": poster, "posterShape": "landscape", "logo": LOGO,
                    "releaseInfo": "Destiny · live", "description": "Destiny, live on YouTube and Kick."})
    for e in embeds():
        p, i = e["platform"], e["id"]
        name = e["title"] if p == "youtube" and e["title"] else (e["title"] or i)
        poster = picture(base, p, i)
        where = PLATFORMS.get(p, p)
        out.append({"id": item_id(p, i), "type": "movie", "name": name, "poster": poster, "background": poster,
                    "posterShape": "landscape", "logo": LOGO,
                    "releaseInfo": f"{e['count']} in chat · {where}",
                    "description": f"{i} on {where}. {e['count']} in destiny.gg chat {'is' if e['count'] == 1 else 'are'} watching it."})
    return out


def picture(base, platform, id_):
    if platform == "youtube":
        return f"https://i.ytimg.com/vi/{urllib.parse.quote(id_)}/hqdefault.jpg"
    if platform in ("kick", "twitch", "rumble"):
        return f"{base}/{platform}/{id_}.jpg"
    if platform == "angelthump":
        return f"https://thumbnail.angelthump.com/thumbnails/{urllib.parse.quote(id_.lower())}.jpeg"
    return f"{POSTERS}/{platform if platform in PLATFORMS else 'live'}.png"


def now(base):
    """GET /now.json, for the site's overview (read every minute while a page is open): live-now.json as
    the watcher keeps it (Destiny, and the growing Kick recordings it follows: chat's top Kick embeds
    and anythingelse), plus "top", chat's embeds on every platform, most watched first, each with where
    it plays. Answered from what's kept here; no request goes out that embeds() wouldn't make anyway."""
    live = kick_live.live_now()
    # The LWOD sheet's rows for his YouTube stream as the watcher last read them (watch.py check_lwod):
    # seconds on YouTube's clock, a draft the editors are still writing.
    try:
        ch = load_json(ROOT / "data" / "cache" / "live-chapters.json", {})
    except (OSError, ValueError):
        ch = {}
    if live.get("youtube") and ch.get("youtube") == live["youtube"]:
        # Where they are in the sheet, or null when no block there is this stream's (the tagging page warns).
        live = {**live, "chapters_sheet": ch.get("sheet"), "chapters_checked": ch.get("checked")}
        if ch.get("chapters"):
            live["chapters"] = ch["chapters"]
    recs = {str(e.get("channel", "")).lower(): e for e in live.get("embeds") or []}
    top = []
    for rank, e in enumerate(embeds()):
        p, i = e["platform"], e["id"]
        row = {"rank": rank, "platform": p, "id": i, "where": PLATFORMS.get(p, p),
               "name": "YouTube" if p == "youtube" else i, "title": e["title"], "count": e["count"],
               "picture": picture(base, p, i), "bigscreen": f"https://www.destiny.gg/bigscreen#{p}/{i}"}
        if p == "youtube":
            row["youtube"] = i
        rec = recs.get(i.lower()) if p == "kick" else None
        if rec and rec.get("src"):
            row["kick"] = {"src": rec["src"], "start": rec.get("start"), "title": rec.get("title") or ""}
        top.append(row)
    return {**live, "top": top, "now": int(time.time())}


def bigscreen(platform, id_):
    return {"externalUrl": f"https://www.destiny.gg/bigscreen#{platform}/{id_}", "name": "destiny.gg",
            "title": "On destiny.gg's bigscreen, with chat", "description": "On destiny.gg's bigscreen, with chat"}


def streams(base, platform, id_):
    def s(name, title, **kw):
        return {"name": name, "title": title, "description": title, **kw}
    if platform == "destiny":
        live = kick_live.live_now()
        out = []
        if live.get("live") and live.get("youtube"):
            out.append(s("YouTube", "Live on YouTube", ytId=live["youtube"]))
        if live.get("live") and live.get("kick_start"):
            out.append(s("Kick", "Live on Kick", url=f"{base}/kick/destiny.m3u8"))
        if live.get("live") and live.get("kick_src"):
            out.append(s("Kick", "Kick with rewind (~25 s behind; seek back on phones and the web)", url=f"{base}/kick/destiny/rewind.m3u8"))
            out.append(s("Kick", FROM_START, url=live["kick_src"]))
        out.append({"externalUrl": "https://www.destiny.gg/bigscreen", "name": "destiny.gg", "title": "On destiny.gg's bigscreen, with chat"})
        return out
    if not up(platform, id_):
        return []
    out = []
    if platform == "youtube":
        out.append(s("YouTube", "YouTube", ytId=id_))
    elif platform == "kick":
        out.append(s("Kick", "Live on Kick", url=f"{base}/kick/{id_.lower()}.m3u8"))
        src = kick_live.recording(id_.lower())
        if src:
            out.append(s("Kick", "Kick with rewind (~25 s behind; seek back on phones and the web)", url=f"{base}/kick/{id_.lower()}/rewind.m3u8"))
            out.append(s("Kick", FROM_START, url=src))
    elif platform in LOOKUPS:
        out.append(s(PLATFORMS[platform], f"Live on {PLATFORMS[platform]}", url=f"{base}/{platform}/{id_}.m3u8"))
    if platform == "linkers":
        out.append({"externalUrl": f"https://linkers.ooo/streaming/channels/{id_}", "name": "Linkers",
                    "title": "On linkers.ooo", "description": "On linkers.ooo"})
    out.append(bigscreen(platform, id_))
    return out


archive_cache = {}  # path -> (when, bytes)
# The addon is public (1.0.0, 6 Dec 2026): every change to what it answers gets a new version, so apps
# notice. Patch for fixes and wording, minor for new rows, platforms or sources, major if ids change
# (that drops people's library and progress). The static files' own manifest (scripts/stremio.mjs)
# keeps its own number the same way.
VERSION = "1.0.1"


def manifest():
    """One addon: DGG Live answered here, the archive's catalogs from the static files on Pages."""
    try:
        catalogs = json.loads(from_pages("manifest.json"))["catalogs"]
    except Exception:
        catalogs = []
    return {
        "id": "dev.strawwaffle.dgg", "version": VERSION, "name": "DGG DVR",
        "description": "Destiny's streams: what destiny.gg's chat is watching right now, every OmniBased upload with LWOD chapters, and Kick's recordings. Unofficial.",
        "logo": "https://strawwaffle.dev/dgg-dvr/icons/icon-192.png", "resources": ["catalog", "meta", "stream"],
        "types": ["movie"], "idPrefixes": [PREFIX, "dggdvr"],
        "catalogs": [{"type": "movie", "id": "dgglive", "name": "DGG Live"}] + catalogs,
        "behaviorHints": {"configurable": False},
    }


def from_pages(path):
    """One of the archive's static files from Pages, kept ARCHIVE_S (they change a few times a day)."""
    hit = archive_cache.get(path)
    if hit and time.time() - hit[0] < ARCHIVE_S:
        return hit[1]
    status["pages"] = status.get("pages", 0) + 1
    body = http(f"{PAGES}/{path}")
    archive_cache[path] = (time.time(), body)
    if len(archive_cache) > 500:
        for k, _ in sorted(archive_cache.items(), key=lambda kv: kv[1][0])[:100]:
            archive_cache.pop(k, None)
    return body


def addon(path, base):
    """(code, body) for /live/<path>, or None when it isn't the addon's."""
    if path == "manifest.json":
        return 200, manifest()
    if path in ("catalog/movie/dgglive.json",) or path.startswith("catalog/movie/dgglive/"):
        return 200, {"metas": items(base)}
    # The archive's catalogs and items: handed on from Pages as they are.
    if re.fullmatch(r"(catalog/movie/dggdvr-[a-z]+(/[^/]+)?|(meta|stream)/movie/dggdvr\.[^/]+)\.json", path):
        try:
            return 200, from_pages(path)
        except urllib.error.HTTPError as e:
            return (404, {"error": "not found"}) if e.code == 404 else (502, {"error": "Pages didn't answer"})
    m = re.fullmatch(r"(meta|stream)/movie/([^/]+)\.json", path)
    if not m:
        return None
    platform, id_ = parse_id(urllib.parse.unquote(m[2]))
    if not platform:
        return 404, {"error": "unknown id"}
    if m[1] == "stream":
        status["plays"] += 1
        return 200, {"streams": streams(base, platform, id_)}
    meta = next((i for i in items(base) if i["id"] == item_id(platform, id_)), None)
    return (200, {"meta": meta}) if meta else (404, {"error": "not up any more"})


def resolve(platform, id_, kind):
    """The address for /<platform>/<id>.<kind>, None when offline or not up; raises when it can't say."""
    if platform not in LOOKUPS or not ID.match(id_) or not up(platform, id_):
        return None
    return (lookup(platform, id_) or {}).get(kind)
