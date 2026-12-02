"""Time a video from the chat visible on screen.

    python -I scripts/ocr_match.py <video seconds> <ocr lines file> <YYYY-MM-DD>

The OCR lines ("nick: message", as read off a frame at <video seconds>) are
looked up in vyneer.me's logs from noon UTC the day before the date to noon UTC
the day after. Each line that matches a logged message (same name, close text)
votes for start = sent - video seconds; the lowest such start among the lines
on screen is the answer (the newest line on screen was sent just before the
frame). Messages too short to be distinctive are skipped.
"""
import difflib
import json
import re
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import get

SPLIT = re.compile(r"([A-Za-z0-9_]{3,})\s*[:;]\s*(.+)$")  # junk before the name (flair icons read as dots) is skipped


def logs(lo, hi):
    """(unix, nick, message) for lo..hi, in the 6 h pieces sync_check caches."""
    out = []
    t = lo - lo % 21600
    while t < hi:
        a = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        b = datetime.fromtimestamp(t + 21600, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        body = json.loads(get(f"https://vyneer.me/tools/logs?from={a}&to={b}", pace=3) or b"{}")
        for sec, msgs in body.items():
            if lo <= int(sec) < hi:
                out.extend((int(sec), m["username"], m["message"]) for m in msgs)
        t += 21600
    return out


def norm(s):
    return re.sub(r"[^a-z0-9 ]", "", s.lower()).strip()


def match(lines, archive, min_len=12):
    by_nick = {}
    for ts, nick, msg in archive:
        by_nick.setdefault(nick.lower(), []).append((ts, msg))
    hits = []
    for line in lines:
        m = SPLIT.search(line)
        if not m or len(norm(m[2])) < min_len:
            continue
        said = norm(m[2])
        # OCR can mangle a name a little; take logged names that read almost the same.
        names = difflib.get_close_matches(m[1].lower(), by_nick.keys(), n=3, cutoff=0.75)
        best = None
        for n in names:
            for ts, msg in by_nick[n]:
                text = norm(msg)
                # The screen may cut a long message; compare against its start.
                r = difflib.SequenceMatcher(None, said, text[: len(said) + 5]).ratio()
                if r >= 0.8 and (best is None or r > best[0]):
                    best = (r, ts, n, msg)
        if best:
            hits.append(best)
    return hits


def main():
    at, path, date = float(sys.argv[1]), sys.argv[2], sys.argv[3]
    lines = [l.strip() for l in open(path, encoding="utf8") if l.strip()]
    d = datetime.strptime(date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    lo, hi = int((d - timedelta(hours=12)).timestamp()), int((d + timedelta(hours=48)).timestamp())
    hits = match(lines, logs(lo, hi))
    for r, ts, n, msg in hits:
        start = ts - at
        print(f"{r:.2f}  {n:20} sent {datetime.fromtimestamp(ts, timezone.utc):%Y-%m-%d %H:%M:%S}  -> start {datetime.fromtimestamp(start, timezone.utc):%H:%M:%S}  {msg[:50]}")
    if hits:
        newest = max(ts for _, ts, _, _ in hits)
        print(f"start ~ {datetime.fromtimestamp(newest - at, timezone.utc):%Y-%m-%d %H:%M:%S} UTC (from the newest matched line)")


if __name__ == "__main__":
    main()
