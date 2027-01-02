"""site/data/edits.json: which moments of his streams the videos on Destiny's YouTube channel were cut from, so
the player can show chat beside them and go on in the full stream.

  {"<video id>": {"t": title, "p": published (unix), "d": seconds, "c": [[from, to, moment], ...]}}

From second `from` to `to` the video shows what was streamed from the unix time `moment` on. Found by words: the
video's automatic captions against the transcripts of the streams of the DAYS before it came out (data/transcripts,
and Kick's or our own for a stream YouTube's are missing for). Runs of N words that are in both vote for an offset;
where the offset changes, the video was cut. Videos it can't place (no transcript of that stream yet) are tried again for
RETRY days.

What each says, for the player's SAID, goes to data/transcripts/edits/<id>.txt: its own captions, with a new line at each
cut. In a folder of its own, so the search over the streams doesn't find everything twice.

Captions come from YouTube, one track a video, PACE seconds apart and PER_RUN a run, newest first, back to FIRST;
a refusal (429, a bot check) stops the run. They're kept in data/captions; what was tried is in data/edits.json.

  python -I scripts/edits.py [--max N] [--again [ID ...]]     --again: place them anew, from the captions kept
"""
import json
import os
import re
import statistics
import subprocess
import sys
import time
from array import array
from bisect import bisect_left
from collections import Counter, defaultdict
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import captions
import transcripts
from common import ROOT, load_json

CHANNEL = "https://www.youtube.com/@destiny/videos"
OUT = ROOT / "site" / "data" / "edits.json"
TRIED = ROOT / "data" / "edits.json"
FIRST = datetime(2026, 1, 1, tzinfo=timezone.utc).timestamp()
DAYS, RETRY = 45, 21
PACE, PER_RUN = 30, 8
N = 5           # words in a run
COMMON = 12     # a run said more often than this says nothing
STEP, SPAN = 4, 12  # the offset is looked up every STEP s, from the words SPAN s either side
ENOUGH = 8      # runs that agree there
COVERED = 0.4   # of the video placed, or it isn't listed
WORD = re.compile(r"[a-z0-9']+")


def norm(text):
    return WORD.findall(re.sub(r"\[[^\]]*\]", "", text.lower()))


def runs(words):
    """The runs of N words in [(seconds, word)], as numbers (good within this process), and each one's second."""
    ws = [hash(w) for _, w in words]
    return array("q", map(hash, zip(*(ws[i:] for i in range(N))))), array("d", (t for t, _ in words[:max(0, len(words) - N + 1)]))


def stream_words(path):
    """A transcript's words, each at about its second: a line has only its start."""
    lines = [l.rstrip("\n").split("\t", 1) for l in open(path, encoding="utf8") if "\t" in l]
    out = []
    for i, (s, text) in enumerate(lines):
        ws, s = norm(text), int(s) + 0.5
        secs = min(10, int(lines[i + 1][0]) + 0.5 - s) if i + 1 < len(lines) else 10
        out += [(s + secs * j / len(ws), w) for j, w in enumerate(ws)]
    return out


def moment(v, t):
    """The unix time at second t of a stream (src/lib/sync.ts, wallAt)."""
    fixes = v.get("fixes") or []
    near = [(t0, statistics.median_low([f[1] for f in fixes[max(0, i - 1):i + 2]])) for i, (t0, _) in enumerate(fixes)]
    off = 0
    if near:
        i = bisect_left([p[0] for p in near], t)
        if i == 0 or i == len(near):
            off = near[min(i, len(near) - 1)][1]
        else:
            (t0, a), (t1, b) = near[i - 1], near[i]
            off = a + (b - a) * (t - t0) / (t1 - t0)
    return v["start"] + t + off + sum(g for a, g in v.get("joins") or [] if t >= a)


def hits(words, streams):
    """streams: runs() of each. (second of the video, stream, offset to the stream's second) of every run that's in both, in order."""
    mine = defaultdict(list)
    for r, t in zip(*runs(words)):
        mine[r].append(t)
    found = defaultdict(list)
    for s, its in streams.items():
        for r, t in zip(*its):
            if r in mine:
                found[r].append((s, t))
    return sorted((t, s, at - t) for r, where in found.items() if len(where) * len(mine[r]) <= COMMON for s, at in where for t in mine[r])


def pieces(hs, end):
    """[from, to, stream, offset] for the parts of a video `end` seconds long."""
    times = [h[0] for h in hs]
    near = lambda a, b: hs[bisect_left(times, a):bisect_left(times, b)]
    fit = lambda s, o, a, b: sum(h[1] == s and abs(h[2] - o) < 2.5 for h in near(a, b))
    parts = []
    for t in range(0, int(end) + 1, STEP):
        votes = Counter()
        around = near(t - SPAN, t + SPAN)
        for _, s, o in around:
            votes[s, o // 2] += 1
            votes[s, o // 2 + 1] += 1
        if not votes:
            continue
        # On a tie, what was playing goes on.
        (s, k), n = max(votes.items(), key=lambda x: (x[1], bool(parts) and x[0][0] == parts[-1][2] and abs(x[0][1] * 2 - parts[-1][3]) < 4))
        if n < ENOUGH:
            continue
        o = statistics.median(h[2] for h in around if h[1] == s and abs(h[2] - k * 2) <= 2)
        if parts and parts[-1][2] == s and abs(parts[-1][3] - o) < 2:
            parts[-1][1] = t
        else:
            parts.append([t, t, s, o])
    # Strays: short, and from a stream hardly in the video.
    total = Counter()
    for a, b, s, _ in parts:
        total[s] += b - a
    parts = [p for p in parts if p[1] - p[0] >= 2 * STEP and total[p[2]] >= 60]
    # The same piece on both sides of a pause or a stray.
    joined = []
    for p in parts:
        if joined and joined[-1][2] == p[2] and abs(joined[-1][3] - p[3]) < 2.5:
            joined[-1][1] = p[1]
        else:
            joined.append(p)
    for p in joined:
        p[3] = statistics.median([h[2] for h in near(p[0] - STEP, p[1] + STEP) if h[1] == p[2] and abs(h[2] - p[3]) < 3] or [p[3]])
    # Each cut, where the words before it fit the one piece best and those after it the other: as late as that
    # holds, as the runs across the cut are in neither.
    for p, q in zip(joined, joined[1:]):
        lo, hi = max(p[0], p[1] - 2 * SPAN), min(q[1], q[0] + 2 * SPAN)
        if q[0] - p[1] > 60:  # something else between them
            continue
        best = max(range(int(lo), int(hi) + 1), key=lambda t: (fit(p[2], p[3], lo, t) + fit(q[2], q[3], t, hi + 1), t))
        p[1] = q[0] = best
    if joined and joined[0][0] <= 60:
        joined[0][0] = 0
    if joined and end - joined[-1][1] <= 60:
        joined[-1][1] = int(end)
    return [p for p in joined if p[1] - p[0] >= 3]


def cuts(parts, tapes):
    """[from, to, moment], a new one too where the stream's own timing shifts."""
    out = []
    for a, b, s, o in parts:
        t, last = a, None
        while t < b:
            shift = moment(tapes[s], t + o) - t
            if last is None or abs(shift - last) >= 2:
                if last is not None:
                    out[-1][1] = t
                out.append([t, b, round(t + shift, 1)])
                last = shift
            t += 120
    return out


class Streams:
    """The streams with a transcript, and their runs (the last ones used kept)."""

    def __init__(self):
        self.tapes, self.runs = {}, {}
        for v in load_json(ROOT / "site" / "data" / "vods.json", []):
            if (transcripts.OUT / f"{v['id']}.txt").exists():
                self.tapes[v["id"]] = v
        have = [(v["start"], v["start"] + v["duration"]) for v in self.tapes.values()]
        for k, x in load_json(transcripts.OUT / "tapes.json", {}).items():
            if x.get("cat") == "dk" and (transcripts.OUT / f"{k}.txt").exists():
                long = x["end"] - x["start"]
                if not any(min(b, x["end"]) - max(a, x["start"]) > long / 2 for a, b in have):
                    self.tapes[k] = {"start": x["start"], "duration": long}

    def before(self, published):
        ids = [k for k, v in self.tapes.items() if published - DAYS * 86400 < v["start"] < published]
        self.runs = {k: self.runs.get(k) or runs(stream_words(transcripts.OUT / f"{k}.txt")) for k in ids}
        return self.runs


def write_said(video, edit):
    cap = json.loads((captions.CAPTIONS / f"{video}.en.json").read_text(encoding="utf8"))
    return transcripts.save(f"edits/{video}", transcripts.vtt_words(cap["vtt"]), [a for a, _, _ in edit["c"]])


def place(video, streams):
    """What edits.json says of a video whose captions are in, and how much of it was placed."""
    cap = json.loads((captions.CAPTIONS / f"{video}.en.json").read_text(encoding="utf8"))
    info, words = cap["info"], [(t, w) for t, text in transcripts.vtt_words(cap["vtt"]) for w in norm(text)]
    end, published = int(info["duration"]), int(info["timestamp"])
    parts = pieces(hits(words, streams.before(published)), end)
    part = sum(b - a for a, b, _, _ in parts) / end
    return {"t": cap["title"], "p": published, "d": end, "c": cuts(parts, streams.tapes)}, part


def listing():
    r = subprocess.run([captions.YTDLP, "--flat-playlist", "--playlist-end", "400", "--no-warnings", "--print", "id", CHANNEL], capture_output=True, text=True, timeout=300)
    return [l for l in r.stdout.split() if re.fullmatch(r"[\w-]{11}", l)]


def save(path, data, **how):
    path.write_text(json.dumps(data, ensure_ascii=False, **how), encoding="utf8")


def main():
    sys.stdout.reconfigure(encoding="utf8", errors="replace")
    args, edits, tried = sys.argv[1:], load_json(OUT, {}), load_json(TRIED, {})
    most = int(args[args.index("--max") + 1]) if "--max" in args else PER_RUN
    now, streams = time.time(), Streams()
    here = lambda v: (captions.CAPTIONS / f"{v}.en.json").exists()

    def search(v):
        got, part = place(v, streams)
        tried[v] = {"p": got["p"], "part": round(part, 2), "at": int(now)}
        if part >= COVERED:
            edits[v] = got
            write_said(v, got)
        else:
            edits.pop(v, None)
            (transcripts.OUT / "edits" / f"{v}.txt").unlink(missing_ok=True)
        save(TRIED, tried, indent=0)
        save(OUT, dict(sorted(edits.items(), key=lambda x: -x[1]["p"])), separators=(",", ":"))
        print(f"edits: {v} {part:.0%} in {len(got['c'])} pieces: {got['t'][:60]}", flush=True)

    if "--again" in args:
        for v in args[args.index("--again") + 1:] or [v for v in tried if here(v)]:
            search(v)
        return
    for v in edits:
        if here(v) and not (transcripts.OUT / "edits" / f"{v}.txt").exists():
            write_said(v, edits[v])
    again = {v for v, x in tried.items() if x.get("part", 1) < 0.9 and now - x["p"] < RETRY * 86400 and now - x["at"] > 5 * 3600}
    for v in again:  # its stream's transcript may have come since
        if here(v):
            search(v)
    captions.PACE = PACE
    done = 0
    for v in listing():
        x = tried.get(v)
        if x and x["p"] and x["p"] < FIRST:
            break  # as far back as it goes
        if x and not (v in again and not here(v)) and ("part" in x or now - x["at"] < 5 * 3600 or x.get("tries", 0) >= 6):
            continue
        if done >= most:
            break
        done += 1
        try:
            ok = captions.fetch(v, "en-orig")
        except captions.Blocked as e:
            print("edits: YouTube refused, stopping:", str(e)[:120])
            break
        except Exception as e:
            print("edits: failed", v, str(e)[:120])
            ok = False
        if ok:
            search(v)
        else:  # no captions, or not yet
            info = load_json(captions.CAPTIONS / f"{v}.en.missing.json", {}).get("info") or {}
            tried[v] = {"p": info.get("timestamp") or 0, "at": int(now), "tries": (x or {}).get("tries", 0) + 1}
            save(TRIED, tried, indent=0)
    print(f"edits: {len(edits)} videos placed, {len(tried)} tried")


if __name__ == "__main__":
    main()
