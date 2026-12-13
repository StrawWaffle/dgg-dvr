"""Shared helpers: polite cached HTTP, title dates, VTT words."""
import hashlib
import html
import json
import re
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "cache"
UA = "dgg-dvr-test/0.1 (chat replay prototype)"

_last = {}


def get(url, pace=0.0, cache=True, accept=None):
    """GET with a file cache and a per-host minimum gap between requests."""
    key = hashlib.sha1(url.encode()).hexdigest()[:20]
    path = CACHE / key
    if cache and path.exists():
        return path.read_bytes()
    host = url.split("/")[2]
    wait = _last.get(host, 0) + pace - time.time()
    if wait > 0:
        time.sleep(wait)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en", **({"Accept": accept} if accept else {})})
    with urllib.request.urlopen(req, timeout=120) as r:
        body = r.read()
    _last[host] = time.time()
    if cache:
        CACHE.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    return body


def title_date(title):
    """'2026-11-06 destiny ...' or '2026 11 06 ...' -> '2026-11-06'."""
    m = re.match(r"\s*(\d{4})[- ](\d{2})[- ](\d{2})", title)
    return f"{m[1]}-{m[2]}-{m[3]}" if m else None


def vtt_words(vtt):
    """Word timings from YouTube's auto-caption VTT: [(seconds, word)]."""
    out = []
    ts = lambda s: sum(float(x) * m for x, m in zip(s.split(":"), (3600, 60, 1)))
    cue = None
    for line in vtt.splitlines():
        m = re.match(r"(\d+:\d+:\d+\.\d+) --> ", line)
        if m:
            cue = ts(m[1])
            continue
        if cue is None or "<c>" not in line:
            continue  # only the lines carrying per-word timings, skips the repeated rollup lines
        first, *rest = re.split(r"<(\d+:\d+:\d+\.\d+)>", line)
        out.append((cue, first))
        for i in range(0, len(rest) - 1, 2):
            out.append((ts(rest[i]), rest[i + 1]))
    words = []
    for t, chunk in out:
        for w in re.findall(r"[a-z']+", html.unescape(re.sub(r"</?c>", "", chunk)).lower()):
            words.append((t, w))
    return words


def load_json(path, default=None):
    p = Path(path)
    return json.loads(p.read_text(encoding="utf8")) if p.exists() else default


SHOWS = ROOT / "src" / "lib" / "shows.json"


def shows():
    """The community shows (src/lib/shows.json, shared with the site)."""
    return load_json(SHOWS, {"shows": []})["shows"]


def show_title(show, title):
    """True when a stream titled `title` counts as the show (always, for a show without a title pattern)."""
    if not show.get("title"):
        return True
    t = title or ""
    return bool(re.search(show["title"], t, re.I)) and not (show.get("not") and re.search(show["not"], t, re.I))


def kick_shows():
    """{Kick channel: show} for the shows on a Kick channel."""
    return {s["kick"]: s for s in shows() if s.get("kick")}


def tidy(ch):
    """The sheet's empty template rows (a subject, no topic, no time) come through as a pile of
    chapters at 0:00: there, keep only those with a topic (or the first, if none has one).
    Also drop an END that isn't last, and exact repeats."""
    if not ch:
        return ch
    at0 = [c for c in ch if c[0] == 0]
    keep0 = [c for c in at0 if ": " in c[1] and not c[1].endswith(": END")] or at0[:1]
    out, seen = [], set()
    last = max(t for t, _ in ch)
    for c in keep0 + [c for c in ch if c[0] != 0]:
        if (c[0], c[1]) in seen or (c[1].split(": ")[-1].strip() == "END" and c[0] != last):
            continue
        seen.add((c[0], c[1]))
        out.append(c)
    return out
