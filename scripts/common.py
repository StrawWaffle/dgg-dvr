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
