"""site/data/embeds.json: what chat watched while Destiny was offline.

    python -I scripts/embeds.py

One request to mitchdev.net's embed history (api.mitchdev.net/dgg/embeds/chart,
polled about every 30 s since early November 2026), reduced to the most-watched
embed other than Destiny's own per 15 minutes, with runs of the same embed
merged: [[start, end, platform, name], ...] in unix seconds. The page reads only
this file, so visitors never call mitchdev's API.

The file is an archive: each run keeps what it already holds from before the
first poll in this response and replaces the rest, so days that have dropped
out of mitchdev's window stay.
"""
import json
import sys
import time
from collections import Counter, defaultdict

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, get

API = "https://api.mitchdev.net/dgg/embeds/chart"
SINCE = 1793491200  # 2026-11-01; the history starts a few days later
STEP = 900


def main():
    now = int(time.time())
    body = json.loads(get(f"{API}?from={SINCE * 1000}&to={now * 1000}", cache=False))
    channels, t = body["ch"], body["t0"]
    votes = defaultdict(Counter)
    for row in body["rows"]:  # [ms since the previous poll, then (channel, dgg viewers, platform viewers, flags) per embed]
        t += row[0]
        for i in range(1, len(row), 4):
            platform, media, name = channels[row[i]]
            if "destiny" in (media.lower(), (name or "").lower()):
                continue
            votes[t // 1000 // STEP][(platform, name or media)] += row[i + 1]
    runs = []
    for b in sorted(votes):
        (platform, name), _ = votes[b].most_common(1)[0]
        a = b * STEP
        if runs and runs[-1][2:] == [platform, name] and runs[-1][1] == a:
            runs[-1][1] = a + STEP
        else:
            runs.append([a, a + STEP, platform, name])
    out = ROOT / "site" / "data" / "embeds.json"
    fresh_from = (body["t0"] // 1000) // STEP * STEP
    kept = [r for r in (json.loads(out.read_text(encoding="utf8")) if out.exists() else []) if r[1] <= fresh_from]
    runs = kept + [r for r in runs if r[0] >= fresh_from]
    out.write_text(json.dumps(runs, separators=(",", ":")), encoding="utf8")
    print(f"{len(kept)} kept from before {time.strftime('%Y-%m-%d', time.gmtime(fresh_from))}; {len(runs)} runs from {time.strftime('%Y-%m-%d', time.gmtime(runs[0][0]))}, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
