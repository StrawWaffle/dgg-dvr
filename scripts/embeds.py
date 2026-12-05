"""site/data/embeds.json: what chat watched while Destiny was offline.

    python -I scripts/embeds.py

One request to mitchdev.net's embed history (api.mitchdev.net/dgg/embeds/chart,
polled about every 30 s since early November 2026), reduced to the most-watched
embed other than Destiny's own per 15 minutes, with runs of the same embed
merged: [[start, end, platform, name], ...] in unix seconds. The 2nd and 3rd most
watched get their own runs with a 5th field, rank 1 or 2. The page reads only
this file, so visitors never call mitchdev's API.

The file is an archive: each run keeps what it already holds from before the
first poll in this response and replaces the rest, so days that have dropped
out of mitchdev's window stay.

From 3 Dec 2026 the owner's dgg-archive records the embed list itself
(GET /embeds): with ARCHIVE_URL set, the runs from its first record on come
from there, weighted by how many chat users embedded each one and for how long.
mitchdev's history (2 Nov to 3 Dec) stays as saved. `--mitchdev` forces the old source.
"""
import json
import re
import sys
import time
from collections import Counter, defaultdict

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, get

API = "https://api.mitchdev.net/dgg/embeds/chart"
SINCE = 1793491200  # 2026-11-01; the history starts a few days later
STEP = 900


def merge(fresh, fresh_from):
    """Keep the saved runs that end by fresh_from, then the fresh ones; write the file."""
    out = ROOT / "site" / "data" / "embeds.json"
    kept = [r for r in (json.loads(out.read_text(encoding="utf8")) if out.exists() else []) if r[1] <= fresh_from]
    runs = kept + [r for r in fresh if r[0] >= fresh_from]
    out.write_text(json.dumps(runs, separators=(",", ":")), encoding="utf8")
    return kept, runs, out


RANKS = 3  # the top embed, then the 2nd and 3rd most watched (rows carry rank 1 and 2 as a 5th field)


def runs_from(votes):
    runs = []
    for rank in range(RANKS):
        last = None
        for b in sorted(votes):
            top = votes[b].most_common(rank + 1)
            if len(top) <= rank:
                last = None
                continue
            (platform, name), _ = top[rank]
            a = b * STEP
            if last and last[2:4] == [platform, name] and last[1] == a:
                last[1] = a + STEP
            else:
                last = [a, a + STEP, platform, name] + ([rank] if rank else [])
                runs.append(last)
    runs.sort(key=lambda r: (r[0], r[4] if len(r) > 4 else 0))
    return runs


def remember_videos(runs, videos):
    """data/youtube-embeds.json: the YouTube videos among chat's top three embeds, by video id, with
    their title and when chat watched them ({"<id>": {"title", "first", "last"}}), for captions.py and
    transcripts.py (the transcript search). The merged list keeps only titles, so it's noted here."""
    path = ROOT / "data" / "youtube-embeds.json"
    known = json.loads(path.read_text(encoding="utf8")) if path.exists() else {}
    for r in runs:
        v = videos.get(r[3]) if r[2] == "youtube" else None
        if not v:
            continue
        e = known.setdefault(v["id"], {"title": r[3], "first": r[0], "last": r[1]})
        e["first"], e["last"] = min(e["first"], r[0]), max(e["last"], r[1])
    path.write_text(json.dumps(known, indent=1, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf8")


def from_archive():
    import archive
    out = ROOT / "site" / "data" / "embeds.json"
    saved = json.loads(out.read_text(encoding="utf8")) if out.exists() else []
    now = int(time.time())
    lo = max(SINCE, (max(r[1] for r in saved) if saved else now) - 2 * 86400)
    changes, gaps = archive.embeds(lo, now)
    if not changes:
        print("archive: no embed records yet")
        return
    # Destiny's own channels: his Kick name and any YouTube stream id the archive saw him use.
    own = {("kick", "destiny")}
    for st in archive.streams(lo, now):
        for platform, p in (st.get("platforms") or {}).items():
            if p and p.get("id"):
                own.add((platform, str(p["id"]).lower()))
    holes = []
    for g in gaps:
        a = g.get("from") or g.get("start") if isinstance(g, dict) else g[0]
        b = g.get("to") or g.get("end") if isinstance(g, dict) else g[1]
        holes.append((archive.unix(a) if isinstance(a, str) else a, archive.unix(b) if isinstance(b, str) else (b or now)))
    votes = defaultdict(Counter)
    videos = {}  # a YouTube embed's title -> its video id and when it was up (for its captions)
    times = [archive.unix(c["at"]) for c in changes] + [now]
    for c, a, e in zip(changes, times, times[1:]):
        for x0, x1 in holes:  # nothing is known while the recorder was away
            if x0 < e and x1 > a:
                e = min(e, x0) if x0 > a else a
        t = a
        while t < e:
            b = t // STEP
            step = min(e, (b + 1) * STEP) - t
            for m in c["embeds"]:
                key = (m["platform"], str(m["id"]).lower())
                if key in own or "destiny" in (str(m["id"]).lower(), (m.get("title") or "").lower()):
                    continue
                # A channel's name, as mitchdev gave it; a YouTube video has only its title.
                name = (m.get("title") or m["id"]) if m["platform"] == "youtube" else m["id"]
                votes[b][(m["platform"], name)] += (m.get("count") or 0) * step
                if m["platform"] == "youtube" and re.fullmatch(r"[\w-]{11}", str(m["id"])):
                    v = videos.setdefault(name, {"id": str(m["id"]), "first": t, "last": t})
                    v["last"] = max(v["last"], t + step)
            t += step
    fresh_from = times[0] // STEP * STEP
    fresh = runs_from(votes)
    remember_videos(fresh, videos)
    kept, runs, out = merge(fresh, fresh_from)
    print(f"archive: {len(kept)} kept from before {time.strftime('%Y-%m-%d %H:%M', time.gmtime(fresh_from))}; {len(runs)} runs, {out.stat().st_size // 1024} KB")


def main():
    import os
    if os.environ.get("ARCHIVE_URL") and "--mitchdev" not in sys.argv:
        from_archive()
        return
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
    runs = runs_from(votes)
    out = ROOT / "site" / "data" / "embeds.json"
    fresh_from = (body["t0"] // 1000) // STEP * STEP
    kept = [r for r in (json.loads(out.read_text(encoding="utf8")) if out.exists() else []) if r[1] <= fresh_from]
    runs = kept + [r for r in runs if r[0] >= fresh_from]
    out.write_text(json.dumps(runs, separators=(",", ":")), encoding="utf8")
    print(f"{len(kept)} kept from before {time.strftime('%Y-%m-%d', time.gmtime(fresh_from))}; {len(runs)} runs from {time.strftime('%Y-%m-%d', time.gmtime(runs[0][0]))}, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
