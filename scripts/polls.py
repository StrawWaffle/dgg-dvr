"""site/data/polls/<month>.json: destiny.gg's chat polls, which vyneer's logs don't have, for the replay.

From the owner's dgg-archive (ARCHIVE_URL, GET /polls). A row is
[unix start, seconds it ran, question, options, votes, 1 if weighted by sub tier]: no names, so
who started a poll stays out. months.json lists the months there are.

Only polls our own collector saw (source "frames", since 9 Nov 2026) are published. The archive also
holds a copy of mitchdev.net's, back to Dec 2018, which is Mitch's to share: with his OK, set
POLL_SOURCES=frames,mitchdev and run it once more.

  python -I scripts/polls.py
"""
import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "data" / "polls"
BASE = os.environ.get("ARCHIVE_URL", "http://api:8000").rstrip("/")
SOURCES = set(os.environ.get("POLL_SOURCES", "frames").split(","))
PAGE = 100


def unix(iso):
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def row(p):
    """The poll as the player reads it, or None for one nobody voted in."""
    votes = [int(v) for v in p["votes"]]
    options = [str(o) for o in p["options"]]
    if not sum(votes) or len(votes) != len(options):
        return None
    out = [unix(p["start_time"]), max(1, round(p["duration"] / 1000)), p["question"], options, votes]
    return out + [1] if p.get("weighted") else out


def by_month(polls):
    """{"2026-12": [row, ...]}, each in order of time."""
    months = {}
    for p in polls:
        r = row(p) if p.get("source") in SOURCES else None
        if r:
            months.setdefault(p["start_time"][:7], []).append(r)
    return {m: sorted(rows, key=lambda r: r[0]) for m, rows in sorted(months.items())}


def fetch():
    """Every poll of SOURCES, newest first; the copy is all older than our own, so it stops there."""
    before, out = None, []
    while True:
        q = {"limit": PAGE, **({"before": before} if before else {})}
        with urllib.request.urlopen(f"{BASE}/polls?{urllib.parse.urlencode(q)}", timeout=60) as r:
            page = json.load(r)
        out += page["data"]
        before = (page.get("nextCursor") or {}).get("before")
        if not before or not page["data"] or not any(p.get("source") in SOURCES for p in page["data"]):
            return out


def main():
    months = by_month(fetch())
    if not months:
        sys.exit("no polls came back; keeping the files there are")
    OUT.mkdir(parents=True, exist_ok=True)
    for m, rows in months.items():
        (OUT / f"{m}.json").write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    have = sorted(p.stem for p in OUT.glob("20??-??.json"))
    (OUT / "months.json").write_text(json.dumps(have), encoding="utf8")
    print(f"polls: {sum(map(len, months.values()))} in {len(months)} months")


if __name__ == "__main__":
    main()
