"""The owner's dgg-archive API: stream sessions, embeds and chat, read-only.

ARCHIVE_URL is its address: http://api:8000 from a container on the dgg-archive
network, or the tailnet address from elsewhere. Times go in as unix seconds.
"""
import json
import os
import urllib.parse
import urllib.request
from datetime import datetime

ARCHIVE = os.environ.get("ARCHIVE_URL", "http://api:8000").rstrip("/")


def _get(path, **params):
    url = f"{ARCHIVE}{path}?{urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})}"
    with urllib.request.urlopen(url, timeout=120) as r:
        return json.loads(r.read())


def unix(iso):
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()) if iso else None


def available():
    try:
        _get("/health")
        return True
    except Exception:
        return False


def streams(lo, hi):
    """Stream sessions overlapping lo..hi: {start, end, precision, kick_vod, broadcast, ...}."""
    return _get("/streams", **{"from": lo, "to": hi})["streams"]


def embeds(lo, hi):
    """(changes, gaps) for lo..hi, asked 31 days at a time (the API's limit)."""
    changes, gaps, a = [], [], lo
    while a < hi:
        b = min(hi, a + 31 * 86400)
        body = _get("/embeds", **{"from": a, "to": b})
        changes += body.get("changes", [])
        gaps += body.get("gaps", [])
        a = b
    seen, out = set(), []
    for c in sorted(changes, key=lambda c: c["at"]):
        if c["at"] not in seen:
            seen.add(c["at"])
            out.append(c)
    return out, gaps


def messages(lo, hi, nick=None, q=None):
    """Every chat message in lo..hi as (unix second, nick, text), oldest first, 5000 per request.
    nick and q (a case-insensitive substring of the text) narrow it on the server."""
    out, seen, a = [], set(), lo
    while True:
        body = _get("/messages", **{"from": a, "to": hi, "limit": 5000, "order": "asc", "nick": nick, "q": q})
        batch = body.get("messages", [])
        for m in batch:
            key = (m["ts"], m["nick"], m["text"])
            if key not in seen:
                seen.add(key)
                out.append((unix(m["ts"]), m["nick"], m["text"]))
        if len(batch) < 5000:
            return out
        nxt = unix(batch[-1]["ts"])
        if nxt <= a:  # 5000 in one second: step past it rather than loop
            nxt = a + 1
        a = nxt
