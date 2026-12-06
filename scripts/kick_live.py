"""Kick's live playlist for players that can't ask Kick themselves (the Stremio / Nuvio addon).

    GET /kick/<channel>.m3u8  ->  302 to Kick's live playlist, with a fresh token
    GET /kick/<channel>.jpg   ->  302 to the stream's current thumbnail (the addon's live posters)

Kick's live playlist needs a token that lasts about 10 minutes, so a static file can't hold it, and
Kick's growing recording ends in #EXT-X-ENDLIST, so players stop where they caught up. This asks
Kick's livestream API when someone presses play and sends the player on to the address it gives.

Only Destiny and the Kick channels in site/data/live-now.json (chat's top embeds) are answered,
so it can't be used to fetch Kick for anyone else. One request to Kick per channel per CACHE_S at
most, however many people press play. Served on its own port (KICK_LIVE_PORT), apart from the
service's /run and /event, so a public tunnel can point at this alone.
"""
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
PATH = re.compile(r"^/kick/([a-z0-9_-]{1,30})\.(m3u8|jpg)$")
cache = {}  # channel -> (when, {"m3u8": playback url, "jpg": thumbnail} or None when offline)
lock = threading.Lock()
status = {"asked": 0, "kick": 0, "last": None}


def allowed():
    names = {"destiny"}
    try:
        live = json.loads((ROOT / "site" / "data" / "live-now.json").read_text(encoding="utf8"))
        names |= {str(e.get("channel", "")).lower() for e in live.get("embeds") or []}
    except (OSError, ValueError):
        pass
    return names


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
    def send(self, code, text, location=None):
        body = text.encode()
        self.send_response(code)
        if location:
            self.send_header("Location", location)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        m = PATH.match(self.path.split("?")[0].lower())
        if not m or m[1] not in allowed():
            return self.send(404, "not a channel this answers for\n")
        status["asked"] += 1
        status["last"] = {"channel": m[1], "kind": m[2], "at": time.time()}
        try:
            url = (playback(m[1]) or {}).get(m[2])
        except Exception as e:
            print(time.strftime("%Y-%m-%d %H:%M:%S"), "kick-live:", m[1], repr(e)[:200], flush=True)
            return self.send(502, "Kick didn't answer\n")
        if not url:
            return self.send(404, f"{m[1]} isn't live on Kick\n")
        self.send(302, "", location=url)

    do_HEAD = do_GET

    def log_message(self, fmt, *args):
        pass  # every play would be a line; status counts them instead


def serve(port):
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
