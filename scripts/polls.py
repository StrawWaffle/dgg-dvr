"""site/data/polls/<month>.json: destiny.gg's chat polls, which vyneer's logs don't have, for the replay.

From the owner's dgg-archive (ARCHIVE_URL, GET /polls). A row is
[unix start, seconds it ran, question, options, votes, 1 if weighted by sub tier (else 0), who
started it, as chat showed]. months.json lists the months there are.

Polls since 9 Nov 2026 are our own collector's; the ones before come from mitchdev.net's archive, with
Mitch's permission (owner, 1 Jan 2027). Published from FIRST on, the first year with streams here.
A run asks again only for this month and the one before; --all for everything.

  python -I scripts/polls.py [--all]
"""
import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "data" / "polls"
BASE = os.environ.get("ARCHIVE_URL", "http://api:8000").rstrip("/")
FIRST = "2022-01"
PAGE = 100


def unix(iso):
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def row(p):
    """The poll as the player reads it, or None for one nobody voted in."""
    votes = [int(v) for v in p["votes"]]
    options = [str(o) for o in p["options"]]
    if not sum(votes) or len(votes) != len(options):
        return None
    return [unix(p["start_time"]), max(1, round(p["duration"] / 1000)), p["question"], options, votes,
            1 if p.get("weighted") else 0, p.get("started_by") or ""]


def by_month(polls, first=FIRST):
    """{"2026-12": [row, ...]} from the month `first` on, each in order of time."""
    months = {}
    for p in polls:
        r = row(p) if p["start_time"][:7] >= first else None
        if r:
            months.setdefault(p["start_time"][:7], []).append(r)
    return {m: sorted(rows, key=lambda r: r[0]) for m, rows in sorted(months.items())}


def fetch(first):
    """Every poll from the month `first` on, newest first."""
    before, out = None, []
    while True:
        q = {"limit": PAGE, **({"before": before} if before else {})}
        with urllib.request.urlopen(f"{BASE}/polls?{urllib.parse.urlencode(q)}", timeout=60) as r:
            page = json.load(r)
        out += page["data"]
        before = (page.get("nextCursor") or {}).get("before")
        if not before or not page["data"] or page["data"][-1]["start_time"][:7] < first:
            return out


def main():
    first = FIRST
    if "--all" not in sys.argv and (OUT / f"{FIRST}.json").exists():
        first = (datetime.now(timezone.utc).replace(day=1) - timedelta(days=1)).strftime("%Y-%m")
    months = by_month(fetch(first), first)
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
