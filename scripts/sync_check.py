"""Test 2: find when a VOD's video time 0 happened, from chat alone.

    python -I scripts/sync_check.py <youtube id> [--around <ISO time>] [--hours N]

Chat repeats what's said on stream a few seconds later. For every rare word in
the video's captions (word at video time t) and every chat message with the
same word (sent at time c), c - t votes for a start time. The votes pile up at
start + chat's reaction lag, and are flat everywhere else.

Without --around it searches the stream's date (from the title) between
12:00 UTC the day before and 12:00 UTC the day after (titles sometimes carry the upload date). Chat comes from vyneer.me/tools/logs
in 6-hour pieces, cached, 2 s apart. Captions are read from $CAPTIONS_DIR
(<id>.en.json files with "vtt" and "info", as a yt-dlp caption fetch saves them).
"""
import argparse
import os
import json
import math
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, get, load_json, title_date, vtt_words

CAPTIONS = Path(os.environ.get("CAPTIONS_DIR", ROOT / "data" / "captions"))
STOP = set("""that this with have what just like they them then there their were
would could should about because really think know going yeah okay right well
when where which while your youre dont doesnt didnt isnt its it's i'm that's don't
from into than more some very also only even much many most here thing things
people want said says say been being does done make made gonna good great
other these those over such will shall back still look time thats whats""".split())
WORD = re.compile(r"[a-z']+")
REACT = 20  # seconds after something is said that chat's echoes are counted


def chat(start, end):
    """[(unix, set(words))] for start..end: from the owner's archive when ARCHIVE_URL is set,
    else from vyneer.me in 6 h pieces aligned to 6 h."""
    if os.environ.get("ARCHIVE_URL"):
        import archive
        return [(s, {w for w in WORD.findall(text.lower()) if len(w) >= 4})
                for s, nick, text in archive.messages(start, end) if nick != "Bot"]
    out = []
    t = start - start % 21600
    while t < end:
        a = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        b = datetime.fromtimestamp(t + 21600, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        body = json.loads(get(f"https://vyneer.me/tools/logs?from={a}&to={b}", pace=3) or b"{}")
        for sec, msgs in body.items():
            s = int(sec)
            if start <= s < end:
                for m in msgs:
                    if m.get("username") == "Bot":
                        continue
                    out.append((s, {w for w in WORD.findall(m["message"].lower()) if len(w) >= 4}))
        t += 21600
    return out


def offsets(words, msgs, lo, hi, max_spoken=12, max_chat=400):
    """Vote histogram {start second: weight} for starts between lo and hi."""
    spoken = defaultdict(list)
    for t, w in words:
        if len(w) >= 4 and w not in STOP:
            spoken[w].append(t)
    said = defaultdict(list)
    for c, ws in msgs:
        for w in ws:
            if w in spoken:
                said[w].append(c)
    votes = Counter()
    for w, ts in spoken.items():
        cs = said.get(w)
        if not cs or len(ts) > max_spoken or len(cs) > max_chat:
            continue
        weight = 1 / (len(ts) * len(cs))  # common words spread thin, rare ones count
        for t in ts:
            for c in cs:
                d = int(c - t)
                if lo <= d <= hi:
                    votes[d] += weight
    return votes


def best(votes, lo, hi):
    """Start second whose next REACT seconds hold the most votes, and how far it stands out."""
    score = {}
    run = sum(votes.get(d, 0) for d in range(lo, lo + REACT))
    for s in range(lo, hi - REACT):
        score[s] = run
        run += votes.get(s + REACT, 0) - votes.get(s, 0)
    if not score:
        return None, 0
    s = max(score, key=score.get)
    vals = sorted(score.values())
    med = vals[len(vals) // 2]
    mad = sorted(abs(v - med) for v in vals)[len(vals) // 2] or 1e-9
    return s, (score[s] - med) / mad


def onset(votes, s):
    """Where chat's echoes start: first second after s - 5 reaching half the peak second's votes."""
    window = {d: votes.get(d, 0) for d in range(s - 5, s + REACT + 5)}
    top = max(window.values())
    return next(d for d in sorted(window) if window[d] >= top / 2), max(window, key=window.get)


def iso(u):
    return datetime.fromtimestamp(u, timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")


def measure(video, around=None):
    """Time one video from chat. around: a known unix start to search +-1 h around."""
    cap = json.loads((CAPTIONS / f"{video}.en.json").read_text(encoding="utf8"))
    words = [tuple(w) for w in cap["words"]] if "words" in cap else vtt_words(cap["vtt"])  # Filmot's, or YouTube's VTT
    title = cap["info"]["title"]
    duration = int(cap["info"].get("duration") or words[-1][0])
    if around:
        lo, hi = around - 3600, around + 3600
    else:
        d = datetime.strptime(title_date(title), "%Y-%m-%d").replace(tzinfo=timezone.utc)
        lo, hi = int((d - timedelta(hours=12)).timestamp()), int((d + timedelta(hours=36)).timestamp())
    msgs = chat(lo, hi + duration + 60)
    votes = offsets(words, msgs, lo, hi)
    s, z = best(votes, lo, hi)
    first, peak = onset(votes, s)

    # Same search per hour of video, narrowed to +-10 min, to catch cuts and drift.
    hours = []
    for h in range(0, duration, 3600):
        part = [(t, w) for t, w in words if h <= t < h + 3600]
        v = offsets(part, msgs, s - 600, s + 600)
        hs, hz = best(v, s - 600, s + 600)
        hours.append((h // 3600, hs - s if hs is not None else None, round(hz, 1)))

    return {"video": video, "title": title, "duration": duration, "words": len(words),
            "messages": len(msgs), "lo": lo, "hi": hi, "window": s, "onset": first, "peak": peak,
            "z": round(z, 1), "hours": hours}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--around", help="known start (ISO, UTC); search +-1 h around it")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    k = int(datetime.fromisoformat(args.around.replace("Z", "+00:00")).timestamp()) if args.around else None
    r = measure(args.video, k)
    if args.json:
        print(json.dumps(r))
        return
    print(f"{r['video']} {r['title'][:60]}")
    print(f"  {r['words']} caption words, {r['messages']} chat messages searched, starts {iso(r['lo'])} .. {iso(r['hi'])}")
    print(f"  echoes start {iso(r['onset'])} (busiest second {iso(r['peak'])}); stands out {r['z']:.0f}x the noise")
    if k:
        print(f"  vs known start {args.around}: onset {r['onset'] - k:+d} s, busiest {r['peak'] - k:+d} s")
    print("  per hour of video (offset from the whole-video answer, s; strength):")
    print("   " + "  ".join(f"h{h}:{'?' if o is None else f'{o:+d}'}({hz})" for h, o, hz in r["hours"]))


if __name__ == "__main__":
    main()
