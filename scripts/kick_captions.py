"""Kick's own captions for its recordings, as transcripts for the site's search.

    python -I scripts/kick_captions.py [--budget MINUTES] [--channel NAME ...] [--list] [--from-site] [--watch]

Every recording in site/data/kick-vods.json (Destiny's, anythingelse's and the channels chat
embedded) lists subtitle tracks in its playlist on stream.kick.com: English, as Kick writes it while
the stream is live, and machine translations. The English track is WebVTT in ~12-second pieces,
about 1,700 for six hours. They're read one every PACE seconds (as chat pages are; AGENTS.md) and
kept in data/cache/kick-subs/<recording>/, so a run that stops resumes where it was. Once a
recording's pieces are all in: data/transcripts/kick-<recording>.txt (scripts/transcripts.py's
format; the seconds are the recording's own, as the player plays it) and its entry in
data/transcripts/tapes.json (channel, title, times, playlist, when Kick deletes it).

Order: the one Kick deletes soonest first, so as few as possible expire unread (reading runs about
six times faster than the video, so the newest have time to wait); a recording that couldn't be
read in full before Kick deletes it is skipped. Only recordings that have ended. A run stops after --budget minutes (default 20) so the updater's other
work goes on; the next run carries on. `--list` prints what's left and how long it would take.
`--from-site` reads the list of recordings from the published site rather than this checkout (the
backfill on the owner's PC, scripts/kick_backfill.ps1, whose checkout isn't kept up to date), and
`--watch` keeps going: when nothing is left it looks again every 30 minutes, and after Kick refuses
it waits 30 minutes rather than stopping.
A recording with no English track is noted in data/cache/kick-subs/<recording>.none and skipped.
`--part k/n` reads only the recordings whose id hashes to k of n, so readers on n machines (each with
its own address) never read the same one; scripts/kick_remote.py brings the others' results here.
`--skip-youtube` (the backfill) leaves out Destiny's recordings that his YouTube transcripts already
cover (80% or more of the recording): it marks them `.none` like a recording without captions, which
the remote readers get too. Kick's captions are about as good as YouTube's (compared on g63yVeVYQ3tV
against RS-NXFj9BuM, 6 December 2026), so this only saves reading the same stream twice.
`--ended-before EPOCH` (the backfill: 1796601600, 7 Dec 2026 00:00 UTC) leaves recordings that ended
later to the home server's Whisper service, so the two never write the same transcript.
"""
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, UA, load_json
import transcripts

KICK = ROOT / "site" / "data" / "kick-vods.json"
CACHE = ROOT / "data" / "cache" / "kick-subs"
PACE = float(os.environ.get("KICK_SUBS_PACE", "2"))
PIECE = 12.5  # seconds of video in a caption piece, about
FIRST = ["destiny", "anythingelse"]  # listed first by --list
CAT = {"destiny": "dk", "anythingelse": "ae"}  # everyone else: "ek"
_last = [0.0]
SITE_LIST = "https://strawwaffle.dev/dgg-dvr/data/kick-vods.json"
FROM_SITE = [False]
PART = [0, 1]  # --part k/n: this reader's k of n
SKIP_YT = [False]  # --skip-youtube
BEFORE = [float("inf")]  # --ended-before EPOCH: later recordings are the home server's Whisper service's


def listed():
    """The recordings, from the checkout or (--from-site) the published site."""
    if not FROM_SITE[0]:
        return load_json(KICK, [])
    req = urllib.request.Request(SITE_LIST, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf8"))


class Blocked(Exception):
    pass


def fetch(url):
    wait = _last[0] + PACE - time.time()
    if wait > 0:
        time.sleep(wait)
    _last[0] = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read().decode("utf8", "replace")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429, 503):
            raise Blocked(f"{e.code} from {url.split('/media/')[0]}")
        raise


def rec_id(src):
    """The recording's id in its playlist path, as the player's kickId() takes it."""
    m = re.search(r"/([\w-]+)/media/", src)
    return m[1] if m else None


def ts(s):
    h, m, rest = s.split(":") if s.count(":") == 2 else ("0", *s.split(":"))
    return int(h) * 3600 + int(m) * 60 + float(rest)


def cues(vtt):
    """[(start seconds, text)] of a WebVTT piece."""
    out, cur = [], None
    for line in vtt.splitlines():
        m = re.match(r"([\d:.]+) --> ", line)
        if m:
            cur = [ts(m[1]), []]
            out.append(cur)
        elif cur is not None and line.strip():
            cur[1].append(line.strip())
        elif not line.strip():
            cur = None
    return [(t, html.unescape(re.sub(r"<[^>]+>", "", " ".join(lines)))) for t, lines in out]


def words(pieces):
    """(seconds, word) pairs from the pieces' cues. Kick's live captions roll: a cue repeats the one
    before it, or its last few words, and adds a few, so only what's new in a cue is kept (after the
    longest run of the previous cue's last words it starts with), timed at the cue's start."""
    key = lambda ws: [re.sub(r"[^\w']", "", w.lower()) for w in ws]  # a cue that only adds a full stop is the same cue
    out, prev = [], []
    for vtt in pieces:
        for t, text in cues(vtt):
            cur = text.split()
            a, b = key(prev), key(cur)
            if a == b:
                continue
            k = next((k for k in range(min(len(a), len(b)), 0, -1) if a[-k:] == b[:k]), 0)
            out.extend((t, w) for w in cur[k:])
            prev = cur
    return out


def youtube_spans():
    """(start, end) of Destiny's YouTube streams that have a transcript here (site/data/vods.json)."""
    return [(v["start"], v["start"] + v["duration"]) for v in load_json(ROOT / "site" / "data" / "vods.json", [])
            if v.get("start") and v.get("duration") and (transcripts.OUT / f"{v['id']}.txt").exists()]


def covered(spans, start, end):
    """How much of start..end those spans cover, 0 to 1."""
    return sum(max(0, min(end, b) - max(start, a)) for a, b in spans) / max(1, end - start)


def todo():
    now = time.time()
    recs = []
    yt = youtube_spans() if SKIP_YT[0] else []
    for r in listed():
        channel, start, end, exp, src, title = r[0], r[1], r[2], r[3], r[4], r[5]
        rid = rec_id(src)
        if not rid or not end or end > now - 600 or end >= BEFORE[0]:  # still live, just ended, or not ours
            continue
        if yt and channel == "destiny" and not (CACHE / f"{rid}.none").exists() and covered(yt, start, end) >= 0.8:
            CACHE.mkdir(parents=True, exist_ok=True)  # before the split, so the other readers get the mark too
            (CACHE / f"{rid}.none").write_text("covered by YouTube transcripts", encoding="utf8")
        if int(hashlib.sha1(rid.encode()).hexdigest(), 16) % PART[1] != PART[0]:  # another reader's
            continue
        if (transcripts.OUT / f"kick-{rid}.txt").exists() or (CACHE / f"{rid}.none").exists():
            continue
        if exp and exp - now < (end - start) / PIECE * PACE * 1.2 + 600:  # couldn't be read in full in time
            continue
        recs.append({"channel": channel, "start": start, "end": end, "exp": exp, "src": src, "title": title, "id": rid})
    return sorted(recs, key=lambda r: r["exp"] or float("inf"))


def one(rec, deadline):
    """Reads one recording's English captions; True once its transcript is written."""
    base = rec["src"].rsplit("/", 1)[0] + "/"  # .../media/hls/
    folder = CACHE / rec["id"]
    folder.mkdir(parents=True, exist_ok=True)
    listing = folder / "playlist.m3u8"
    if not listing.exists():
        master = fetch(rec["src"])
        m = re.search(r'TYPE=SUBTITLES[^\n]*LANGUAGE="en"[^\n]*|TYPE=SUBTITLES[^\n]*NAME="English"[^\n]*', master)
        uri = re.search(r'URI="([^"]+)"', m[0])[1] if m else None
        if not uri:
            (CACHE / f"{rec['id']}.none").write_text("no English subtitles", encoding="utf8")
            return False
        listing.write_text(base + uri + "\n" + fetch(base + uri), encoding="utf8")
    head, body = listing.read_text(encoding="utf8").split("\n", 1)
    sub_base = head.rsplit("/", 1)[0] + "/"
    names = [l.strip() for l in body.splitlines() if l.strip() and not l.startswith("#")]
    for i, name in enumerate(names):
        piece = folder / f"{i:05d}.vtt"
        if piece.exists():
            continue
        if time.time() > deadline:
            return False
        piece.write_text(fetch(sub_base + name), encoding="utf8")
    pieces = [(folder / f"{i:05d}.vtt").read_text(encoding="utf8") for i in range(len(names))]
    tape = f"kick-{rec['id']}"
    if not transcripts.save(tape, words(pieces)):
        (CACHE / f"{rec['id']}.none").write_text("captions empty", encoding="utf8")
        return False
    transcripts.save_tape(tape, {"cat": CAT.get(rec["channel"], "ek"), "channel": rec["channel"], "title": rec["title"],
                                 "start": rec["start"], "end": rec["end"], "src": rec["src"], "exp": rec["exp"]})
    for f in folder.glob("*"):  # the transcript has it all now
        f.unlink()
    folder.rmdir()
    return True


def run(budget_min=20.0, channels=None, watch=False):
    """Reads recordings, soonest expiry first, the list looked at again after each one, until the
    budget runs out (or, with watch, for good)."""
    deadline = time.time() + budget_min * 60
    done, failed = 0, {}  # id -> (tries, when it may be tried again)
    while time.time() < deadline:
        try:
            recs = [r for r in todo() if failed.get(r["id"], (0, 0))[1] <= time.time()
                    and (not channels or r["channel"] in channels)]
        except Exception as e:
            print(f"kick captions: list unavailable ({str(e)[:100]})", flush=True)
            if not watch:
                break
            time.sleep(600)
            continue
        if not recs:
            if not watch:
                break
            time.sleep(1800)
            continue
        rec = recs[0]
        try:
            if one(rec, deadline):
                done += 1
                print(f"{time.strftime('%Y-%m-%d %H:%M')} kick captions: {rec['channel']} {rec['id']} written", flush=True)
        except Blocked as e:
            print(f"{time.strftime('%Y-%m-%d %H:%M')} kick captions: Kick refused ({e})", flush=True)
            if not watch:
                break
            time.sleep(1800)
        except Exception as e:  # one recording's trouble shouldn't stop the rest
            print(f"{time.strftime('%Y-%m-%d %H:%M')} kick captions: {rec['channel']} {rec['id']} failed: {str(e)[:120]}", flush=True)
            # a network hiccup shouldn't cost the recording: try again in 30 min, then 2 h, then not
            # again in this run (todo() drops it anyway once it can't be read before Kick deletes it)
            tries = failed.get(rec["id"], (0, 0))[0] + 1
            failed[rec["id"]] = (tries, time.time() + (1800, 7200)[tries - 1] if tries < 3 else float("inf"))
            time.sleep(60)
    return done


def main():
    args = sys.argv[1:]
    budget = float(args[args.index("--budget") + 1]) if "--budget" in args else 20.0
    channels = set(a.lower() for a in args[args.index("--channel") + 1:] if not a.startswith("--")) if "--channel" in args else None
    FROM_SITE[0] = "--from-site" in args
    SKIP_YT[0] = "--skip-youtube" in args
    if "--ended-before" in args:
        BEFORE[0] = float(args[args.index("--ended-before") + 1])
    if "--part" in args:
        PART[:] = [int(x) for x in args[args.index("--part") + 1].split("/")]
    if "--list" in args:
        left = todo()
        hours = sum(r["end"] - r["start"] for r in left) / 3600
        for ch in sorted({r["channel"] for r in left}, key=lambda c: (c not in FIRST, c)):
            rs = [r for r in left if r["channel"] == ch]
            print(f"{ch:20} {len(rs):3} recordings {sum(r['end'] - r['start'] for r in rs) / 3600:6.1f} h")
        print(f"left: {len(left)} recordings, {hours:.0f} h of video, ~{hours * 3600 / PIECE * PACE / 3600:.0f} h to read at {PACE:g} s a piece")
        return
    print(f"{run(budget, channels, '--watch' in args)} transcripts written")


if __name__ == "__main__":
    main()
