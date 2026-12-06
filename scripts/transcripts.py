"""What was said on each stream, from its captions, for the site's transcript search.

    python -I scripts/transcripts.py [--force] [VIDEO ...]

Writes data/transcripts/<id>.txt for every stream in site/data/vods.json that has captions
and no transcript yet: one line per stretch of up to 10 seconds, "<second>\t<words>", the
second being the video's own (as the player's &t=). The build (scripts/said.mjs) indexes them.

Captions are read from the directories in $CAPTIONS_DIRS (separated like PATH), then
$CAPTIONS_DIR, then data/captions: <id>.en.json, either a yt-dlp fetch ({"vtt": ...}, as
captions.py and the Workshop's transcript tool save them) or Filmot's ({"words": [[s, w]]}).
A VTT wins over Filmot's words, which are only spread evenly along each line.
"""
import contextlib
import html
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, load_json

OUT = ROOT / "data" / "transcripts"
# Held while a transcript or tapes.json is written. service.py sets it to its update lock, so the Whisper
# worker (a thread there) never writes while an update is pulling, rebasing or committing.
WRITE_LOCK = contextlib.nullcontext()
LINE = 10  # seconds a line covers at most


def caption_dirs():
    dirs = [Path(d) for d in os.environ.get("CAPTIONS_DIRS", "").split(os.pathsep) if d]
    if os.environ.get("CAPTIONS_DIR"):
        dirs.append(Path(os.environ["CAPTIONS_DIR"]))
    dirs.append(ROOT / "data" / "captions")
    return dirs


def vtt_words(vtt):
    """[(seconds, word)] from YouTube's auto-caption VTT, as spoken (case and digits kept)."""
    ts = lambda s: sum(float(x) * m for x, m in zip(s.split(":"), (3600, 60, 1)))
    out, cue = [], None
    for line in vtt.splitlines():
        m = re.match(r"(\d+:\d+:\d+\.\d+) --> ", line)
        if m:
            cue = ts(m[1])
            continue
        if cue is None or "<c>" not in line:
            continue  # only the lines with per-word timings; the others repeat them
        first, *rest = re.split(r"<(\d+:\d+:\d+\.\d+)>", line)
        chunks = [(cue, first)] + [(ts(rest[i]), rest[i + 1]) for i in range(0, len(rest) - 1, 2)]
        for t, chunk in chunks:
            for w in html.unescape(re.sub(r"</?c>", "", chunk)).split():
                out.append((t, w))
    return out


def words_for(video):
    """The video's words from the first caption file with a VTT, else from the first word list."""
    fallback = None
    for d in caption_dirs():
        p = d / f"{video}.en.json"
        if not p.exists():
            continue
        cap = json.loads(p.read_text(encoding="utf8"))
        if cap.get("vtt"):
            return vtt_words(cap["vtt"])
        if fallback is None and cap.get("words"):
            fallback = [(float(t), str(w)) for t, w in cap["words"]]
    return fallback


class NoBlockList(Exception):
    """No blocked-word list here: transcripts aren't written (they'd carry words the repo must never)."""


# A reader whose transcripts are blanked later, where they're brought in (the remote backfill readers;
# scripts/kick_remote.py pull blanks them on the owner's PC), sets this to write them unblanked.
BLANKED_LATER = os.environ.get("TRANSCRIPTS_BLANKED_LATER") == "1"


def blocked():
    """Words the repo's pre-commit hook refuses (its local `bad=` pattern, never in the repo), so a
    transcript that happens to say one can still be committed: they're blanked like YouTube's own
    censored words. No hook, or no bad= in it: None, and save() refuses (unless BLANKED_LATER)."""
    hooks = os.environ.get("GIT_HOOKS_DIR") or ROOT / ".git" / "hooks"
    try:
        m = re.search(r"^bad='([^']+)'", (Path(hooks) / "pre-commit").read_text(encoding="utf8"), re.M)
    except OSError:
        return None
    return re.compile(rf"\S*(?:{m[1]})\S*", re.I) if m else None


def lines(words):
    """Words as "<second>\t<text>" lines, a new line every LINE seconds or at a long pause."""
    out, start, cur, last = [], None, [], None
    for t, w in sorted(words, key=lambda x: x[0]):
        w = w.replace("\t", " ").replace("\n", " ").strip()
        if not w or w in ("[Music]", "[Applause]"):
            continue
        if cur and (t - start >= LINE or t - last > 3):
            out.append(f"{int(start)}\t{' '.join(cur)}")
            cur = []
        if not cur:
            start = t
        cur.append(w)
        last = t
    if cur:
        out.append(f"{int(start)}\t{' '.join(cur)}")
    return out


def save(tape, words):
    """data/transcripts/<tape>.txt from (seconds, word) pairs; False if there were no words."""
    text = lines(words) if words else None
    bad = blocked()
    if bad is None and not BLANKED_LATER:
        hooks = os.environ.get("GIT_HOOKS_DIR") or ROOT / ".git" / "hooks"
        raise NoBlockList(f"no blocked-word list at {hooks}: not writing {tape}")
    if text and bad:
        text = [bad.sub("[ __ ]", l) for l in text]
    if not text:
        return False
    OUT.mkdir(parents=True, exist_ok=True)
    # Written beside the cache and moved in whole: a publish (or a pull) never sees half a file.
    tmp = ROOT / "data" / "cache" / f"{tape}.txt.tmp"
    tmp.parent.mkdir(parents=True, exist_ok=True)
    tmp.write_text("\n".join(text) + "\n", encoding="utf8", newline="\n")
    with WRITE_LOCK:
        os.replace(tmp, OUT / f"{tape}.txt")
    return True


# What the search needs to know of a transcript that isn't one of Destiny's indexed streams (those
# come from site/data/vods.json): {"<tape>": {"cat", "channel", "title", "start", "end", "src"?, "exp"?}}.
# cat: "dk" Destiny's Kick recording, "ae" anythingelse's, "ek" another channel chat embedded (Kick),
# "ey" a YouTube video chat embedded. Kept after Kick deletes a recording: the text stays searchable.
TAPES = OUT / "tapes.json"


def tapes():
    return load_json(TAPES, {})


def save_tape(tape, info):
    """Adds one entry. Several writers may be at it (the updater, the Whisper worker), so it's read and
    written under a lock where the system has one (not Windows, where the owner's PC is one writer) and
    replaced in one step. The lock file lives in data/cache, which isn't published."""
    OUT.mkdir(parents=True, exist_ok=True)
    (ROOT / "data" / "cache").mkdir(parents=True, exist_ok=True)
    with WRITE_LOCK, open(ROOT / "data" / "cache" / "tapes.lock", "a") as lock:
        try:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        except ImportError:
            pass
        known = tapes()
        known[tape] = info
        tmp = ROOT / "data" / "cache" / "tapes.json.tmp"
        tmp.write_text(json.dumps(known, indent=1, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf8", newline="\n")
        os.replace(tmp, TAPES)


def write(video, force=False, info=None):
    if (OUT / f"{video}.txt").exists() and not force:
        return False
    if not save(video, words_for(video)):
        return False
    if info:
        save_tape(video, info)
    return True


def write_missing(force=False, only=None):
    vods = load_json(ROOT / "site" / "data" / "vods.json", [])
    ids = only or [v["id"] for v in vods]
    n = sum(write(i, force) for i in ids)
    # YouTube videos chat embedded (data/youtube-embeds.json, from embeds.py), once captions.py has them.
    if not only:
        for vid, e in load_json(ROOT / "data" / "youtube-embeds.json", {}).items():
            n += write(vid, force, {"cat": "ey", "channel": e.get("channel") or "", "title": e.get("title") or vid,
                                    "start": e["first"], "end": e.get("last") or e["first"]})
    return n


def main():
    args = sys.argv[1:]
    force = "--force" in args
    only = [a for a in args if not a.startswith("--")] or None
    n = write_missing(force, only)
    have = len(list(OUT.glob("*.txt"))) if OUT.exists() else 0
    print(f"{n} transcripts written, {have} in data/transcripts")


if __name__ == "__main__":
    main()
