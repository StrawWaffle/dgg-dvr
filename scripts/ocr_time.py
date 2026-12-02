"""Time videos from the destiny.gg chat shown on screen (for videos with no captions).

    python -I scripts/ocr_time.py <video id> [...]        # or --missing: every untimed one

For each video: frames at 10 %, 50 % and 90 % of its length (scripts/frames.py,
a few MB each), Windows OCR on each whole frame (scripts/ocr.ps1), and the lines
read matched against vyneer.me's logs around the stream's date
(scripts/ocr_match.py). In each frame the newest matched line was sent just
before the frame was captured, so start = sent - frame time (+ OCR_LAG, the
overlay's delay, measured on Kick-timed streams). Results go to
data/ocr_timing.json; build_index.py uses them for videos chat can't time.
YouTube is asked for one video's address every 15 s at most.
"""
import json
import os
import re
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, load_json
import frames
import ocr_match

FRACTIONS = (0.1, 0.5, 0.9)
OUT = ROOT / "data" / "ocr_timing.json"
OCR_PS1 = str(ROOT / "scripts" / "ocr.ps1")


def ocr(path):
    out = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", OCR_PS1, path],
                         capture_output=True, timeout=120)
    lines = []
    for raw in out.stdout.decode("utf-8", "replace").splitlines():
        raw = raw.strip()
        if raw.startswith("{"):
            try:
                lines.append(json.loads(raw, strict=False)["text"])
            except ValueError:
                pass
    return lines


def time_video(v, archive_cache):
    d = datetime.strptime(v["date"], "%Y-%m-%d").replace(tzinfo=timezone.utc)
    lo, hi = int((d - timedelta(hours=12)).timestamp()), int((d + timedelta(hours=48)).timestamp())
    key = (lo, hi)
    if key not in archive_cache:
        archive_cache.clear()
        archive_cache[key] = ocr_match.logs(lo, hi)
    archive = archive_cache[key]
    times = [round(v["duration"] * f) for f in FRACTIONS]
    points = []
    with tempfile.TemporaryDirectory() as tmp:
        for t, path in frames.frames(v["youtube"], times, tmp):
            hits = ocr_match.match(ocr(path), archive)
            if len(hits) >= 2:  # one line could be a coincidence; two that agree are not
                starts = sorted(ts - t for _, ts, _, _ in hits)
                newest = max(ts for _, ts, _, _ in hits) - t
                # The lines on one screen were sent within a minute or two of each other.
                if starts[-1] - starts[0] < 300:
                    points.append({"t": t, "start": newest, "lines": len(hits)})
    return points


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    timing = load_json(OUT, {})
    vods = load_json(ROOT / "data" / "vods.json")
    if sys.argv[1:] == ["--missing"]:
        have = {x["id"] for x in load_json(ROOT / "site" / "data" / "vods.json")}
        other = re.compile(r"\s*\d{4}[- ]\d\d[- ]\d\d\s+(dariusirl|hasanabi|connorpoints|faetheewell|radiantsol)\b", re.I)
        seen, todo = [], []
        for v in vods:
            if other.match(v["title"]) or any(s["date"] == v["date"] and abs(s["duration"] - v["duration"]) <= 3 for s in seen):
                continue
            seen.append(v)
            if v["youtube"] not in have and v["youtube"] not in timing:
                todo.append(v)
    else:
        todo = [v for v in vods if v["youtube"] in sys.argv[1:]]
    todo.sort(key=lambda v: v["date"])
    cache, last = {}, 0.0
    for i, v in enumerate(todo):
        wait = last + 15 - time.time()
        if wait > 0:
            time.sleep(wait)
        last = time.time()
        try:
            points = time_video(v, cache)
        except Exception as e:  # a removed or blocked video shouldn't stop the run
            print(f"[{i + 1}/{len(todo)}] {v['youtube']} failed: {str(e)[:120]}", flush=True)
            continue
        start = statistics.median(p["start"] for p in points) if points else None
        timing[v["youtube"]] = {"start": start, "points": points, "date": v["date"], "title": v["title"]}
        OUT.write_text(json.dumps(timing, indent=1), encoding="utf8")
        shown = datetime.fromtimestamp(start, timezone.utc).strftime("%Y-%m-%d %H:%M:%S") if start else "not found"
        print(f"[{i + 1}/{len(todo)}] {v['youtube']} {v['date']} {len(points)}/3 frames -> {shown}  {v['title'][:50]}", flush=True)


if __name__ == "__main__":
    main()
