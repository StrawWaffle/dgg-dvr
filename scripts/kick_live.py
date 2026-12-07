"""Kick's live playlist for players that can't ask Kick themselves (the Stremio / Nuvio addon).

    GET /kick/<channel>.m3u8  ->  302 to Kick's live playlist, with a fresh token
    GET /kick/<channel>.jpg   ->  302 to the stream's current thumbnail (the addon's live posters)
    GET /kick/<channel>/rewind.m3u8 (and rewind/<rendition>.m3u8)  ->  Kick's recording so far, as a
        live playlist: players that can seek in live HLS (Nuvio, Stremio Web) rewind to the start
        and still follow the stream. Only the playlists pass through here, never the video.

Kick's live playlist needs a token that lasts about 10 minutes, so a static file can't hold it, and
Kick's growing recording ends in #EXT-X-ENDLIST, so players stop where they caught up. This asks
Kick's livestream API when someone presses play and sends the player on to the address it gives.

Only Destiny and the Kick channels in site/data/live-now.json (chat's top embeds) are answered,
so it can't be used to fetch Kick for anyone else. One request to Kick per channel per CACHE_S at
most, however many people press play. Served on its own port (KICK_LIVE_PORT), apart from the
service's /run and /event, so a public tunnel can point at this alone.
"""
import gzip
import json
import os
import re
import threading
import time
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import watch
from common import ROOT

CACHE_S = float(os.environ.get("KICK_LIVE_CACHE_S", "120"))  # well inside the token's ~10 minutes
PATH = re.compile(r"^/kick/([a-z0-9_-]{1,30})(?:\.(m3u8|jpg)|/rewind(?:/([a-z0-9]{1,16}))?\.m3u8)$")
REWIND_CACHE_S = float(os.environ.get("KICK_REWIND_CACHE_S", "4"))  # under a piece's 12.5 s
rewind_cache = {}  # recording playlist url -> (when, text)
cache = {}  # channel -> (when, {"m3u8": playback url, "jpg": thumbnail} or None when offline)
lock = threading.Lock()
status = {"asked": 0, "kick": 0, "last": None}


def live_now():
    try:
        return json.loads((ROOT / "site" / "data" / "live-now.json").read_text(encoding="utf8"))
    except (OSError, ValueError):
        return {}


def allowed():
    """Destiny, the Kick embeds the site lists, and the Kick channels chat has up (live_addon)."""
    import live_addon
    try:
        up = {e["id"].lower() for e in live_addon.embeds() if e["platform"] == "kick"}
    except Exception:
        up = set()
    return {"destiny"} | {str(e.get("channel", "")).lower() for e in live_now().get("embeds") or []} | up


def recording(channel):
    """The master playlist of Kick's growing recording of the channel's live stream, or None."""
    live = live_now()
    if channel == "destiny":
        return live.get("kick_src") if live.get("live") else None
    return next((e.get("src") for e in live.get("embeds") or [] if str(e.get("channel", "")).lower() == channel), None)


def kick_text(url):
    """A playlist from Kick, shared by everyone asking within REWIND_CACHE_S."""
    hit = rewind_cache.get(url)
    if hit and time.time() - hit[0] < REWIND_CACHE_S:
        return hit[1]
    status["kick_playlists"] = status.get("kick_playlists", 0) + 1
    text = watch.fetch(url, accept="application/vnd.apple.mpegurl").decode("utf8")
    rewind_cache[url] = (time.time(), text)
    for k in [k for k, v in rewind_cache.items() if time.time() - v[0] > 60]:
        rewind_cache.pop(k, None)
    return text


def rewind_master(src):
    """Kick's master playlist with each rendition pointed here; captions left out (their playlists
    say finished, which would stop some players)."""
    out = []
    for line in kick_text(src).splitlines():
        if line.startswith("#EXT-X-MEDIA:TYPE=SUBTITLES"):
            continue
        if line.startswith("#EXT-X-STREAM-INF"):
            line = re.sub(r',SUBTITLES="[^"]*"', "", line)
        elif line and not line.startswith("#"):
            m = re.match(r"^([a-z0-9]{1,16})/playlist\.m3u8$", line)
            if not m:
                continue
            line = f"rewind/{m[1]}.m3u8"
        out.append(line)
    return "\n".join(out) + "\n"


def rewind_media(src, rendition):
    """One rendition's playlist so far, without #EXT-X-ENDLIST (Kick writes it while the stream is
    still going), so players keep reloading it; pieces point straight at Kick."""
    base = src.rsplit("/", 1)[0] + f"/{rendition}/"
    out = []
    for line in kick_text(base + "playlist.m3u8").splitlines():
        if line.startswith("#EXT-X-ENDLIST"):
            continue
        if line and not line.startswith("#") and "://" not in line:
            line = base + line
        out.append(line)
    return "\n".join(out) + "\n"


def playback(channel):
    """{"m3u8", "jpg"} for the channel's live stream, None when it's offline; raises when Kick can't say."""
    with lock:
        hit = cache.get(channel)
        if hit and time.time() - hit[0] < CACHE_S:
            return hit[1]
        status["kick"] += 1
        try:
            data = json.loads(watch.fetch(f"https://kick.com/api/v2/channels/{channel}/livestream")).get("data") or {}
            thumb = (data.get("thumbnail") or {}).get("src") or ""
            url = {"m3u8": data["playback_url"], "jpg": re.sub(r"height=\d+", "height=360", thumb)} if data.get("playback_url") else None
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            url = None
        cache[channel] = (time.time(), url)
        return url


class Handler(BaseHTTPRequestHandler):
    def send(self, code, text, location=None, kind="text/plain; charset=utf-8"):
        body = text.encode()
        zipped = len(body) > 1000 and "gzip" in self.headers.get("Accept-Encoding", "")
        if zipped:
            body = gzip.compress(body, 5)
        self.send_response(code)
        if location:
            self.send_header("Location", location)
        if zipped:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, code, body):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        zipped = len(data) > 1000 and "gzip" in self.headers.get("Accept-Encoding", "")
        if zipped:
            data = gzip.compress(data, 5)
        self.send_response(code)
        if zipped:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def other(self, path):
        """The DGG Live addon and its Twitch / Rumble / AngelThump lookups (live_addon.py); False when neither."""
        import live_addon
        host = self.headers.get("Host", "")
        base = ("http://" if host.startswith(("127.0.0.1", "localhost")) else "https://") + host
        # The addon: at the root (its address is <host>/manifest.json), and under /live/ as first published.
        if path == "/now.json":
            try:
                self.json(200, live_addon.now(base))
            except Exception as e:
                print(time.strftime("%Y-%m-%d %H:%M:%S"), "now.json:", repr(e)[:200], flush=True)
                self.json(502, {"error": "not available"})
            return True
        sub = path[len("/live/"):] if path.startswith("/live/") else path[1:]
        if sub == "manifest.json" or sub.startswith(("catalog/", "meta/", "stream/")):
            try:
                found = live_addon.addon(sub, base)
            except Exception as e:
                print(time.strftime("%Y-%m-%d %H:%M:%S"), "live addon:", path, repr(e)[:200], flush=True)
                found = (502, {"error": "lookup failed"})
            self.json(*(found or (404, {"error": "not found"})))
            return True
        m = re.match(r"^/(twitch|rumble|angelthump|linkers)/([A-Za-z0-9_-]{1,64})\.(m3u8|jpg)$", path)
        if not m:
            return False
        try:
            url = live_addon.resolve(m[1], m[2], m[3])
        except Exception as e:
            print(time.strftime("%Y-%m-%d %H:%M:%S"), "live addon:", path, repr(e)[:200], flush=True)
            self.send(502, "the platform didn't answer\n")
            return True
        if url:
            self.send(302, "", location=url)
        else:
            self.send(404, "not live, or not up in chat\n")
        return True

    def do_GET(self):
        if self.other(self.path.split("?")[0]):
            return
        m = PATH.match(self.path.split("?")[0].lower())
        if not m or m[1] not in allowed():
            return self.send(404, "not a channel this answers for\n")
        status["asked"] += 1
        status["last"] = {"channel": m[1], "kind": m[2] or "rewind", "at": time.time()}
        if not m[2]:
            return self.rewind(m[1], m[3])
        try:
            url = (playback(m[1]) or {}).get(m[2])
        except Exception as e:
            print(time.strftime("%Y-%m-%d %H:%M:%S"), "kick-live:", m[1], repr(e)[:200], flush=True)
            return self.send(502, "Kick didn't answer\n")
        if not url:
            return self.send(404, f"{m[1]} isn't live on Kick\n")
        self.send(302, "", location=url)

    def rewind(self, channel, rendition):
        src = recording(channel)
        if not src:
            return self.send(404, f"no recording of {channel}'s live stream yet\n")
        try:
            text = rewind_media(src, rendition) if rendition else rewind_master(src)
        except urllib.error.HTTPError as e:
            return self.send(404 if e.code in (403, 404) else 502, f"Kick answered {e.code}\n")
        except Exception as e:
            print(time.strftime("%Y-%m-%d %H:%M:%S"), "kick-live rewind:", channel, repr(e)[:200], flush=True)
            return self.send(502, "Kick didn't answer\n")
        self.send(200, text, kind="application/vnd.apple.mpegurl")

    do_HEAD = do_GET

    def log_message(self, fmt, *args):
        pass  # every play would be a line; status counts them instead


def serve(port):
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
