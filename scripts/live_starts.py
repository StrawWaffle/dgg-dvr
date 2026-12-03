"""data/live.json: when each stream went live, from the bot's replies to !live in chat.

    python -I scripts/live_starts.py [--all]

Whenever someone types !live, destiny.gg's bot answers "Viewers: 269. Stream live as of
1m 55s ago". Each answer pins the go-live second: to the second when it shows seconds,
to the minute when it shows only minutes or hours. The answers are read from the owner's
dgg-archive (ARCHIVE_URL), which has chat back to 2022, filtered on the server to the
bot's replies, so this is a small download.

Answers that agree become one session (data/live-sessions.json, kept between runs; only
the last few days are read again unless --all). Sessions are then matched one-to-one
to videos by the date in the title and the length: a session the bot still answered for
well after a video would have ended isn't that video's.

Checked on 3 Dec 2026: within 4 s of Kick's own start on 11 of 12 streams, and of the
caption-timed start on 7 of 9 (two uploads began 22 s and 235 s after go-live, so a
trimmed upload is the one way this goes wrong; captions, when there are any, win).
"""
import json
import re
import sys
import time
from datetime import datetime, timedelta, timezone

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, load_json
import archive

SESSIONS = ROOT / "data" / "live-sessions.json"
OUT = ROOT / "data" / "live.json"
FIRST = int(datetime(2022, 1, 1, tzinfo=timezone.utc).timestamp())
REPLY = re.compile(r"live as of\s+(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s\s*)?ago", re.I)
OTHER_CHANNELS = {"dariusirl", "hasanabi", "connorpoints", "faetheewell", "radiantsol"}


def windows(lo, hi):
    """(earliest, latest) go-live second for every !live answer in lo..hi."""
    out = []
    a = lo
    while a < hi:  # a quarter at a time keeps each answer small
        b = min(hi, a + 92 * 86400)
        for t, nick, text in archive.messages(a, b, nick="Bot", q="live as of"):
            m = REPLY.search(text)
            if not m or not any(m.groups()):
                continue
            ago = int(m[1] or 0) * 3600 + int(m[2] or 0) * 60 + int(m[3] or 0)
            if m[3] is not None:  # to the second
                out.append((t - ago - 1, t - ago + 1, t))
            else:  # shown in whole minutes: up to 59 s more
                out.append((t - ago - 59, t - ago, t))
        a = b
    return out


def sessions(ws):
    """Answers whose windows agree (to 30 s) as one session: {start, spread, n, last}."""
    out = []
    for lo, hi, t in sorted(ws):
        s = out[-1] if out else None
        if s and lo <= s["hi"] + 30 and hi >= s["lo"] - 30:
            nlo, nhi = max(s["lo"], lo), min(s["hi"], hi)
            if nlo > nhi:  # off by a second or two: meet in the middle
                nlo = nhi = (nlo + nhi) // 2
            s.update(lo=nlo, hi=nhi, n=s["n"] + 1, last=max(s["last"], t))
        else:
            out.append({"lo": lo, "hi": hi, "n": 1, "last": t})
    return [{"start": (s["lo"] + s["hi"]) // 2, "spread": s["hi"] - s["lo"], "n": s["n"], "last": s["last"]} for s in out]


def match(vods, found):
    """{video id: session} one-to-one. A session belongs to a video when it went live on the
    title's date in American time (04:00 UTC that day to 13:00 UTC the next) and the bot
    wasn't still answering more than 15 min after the video would have ended. Closest fit
    of length first."""
    pairs = []
    for v in vods:
        title_word = (re.match(r"\s*\d{4}[- ]\d\d[- ]\d\d\s+(\S+)", v["title"]) or [None, ""])[1].lower()
        if title_word in OTHER_CHANNELS:
            continue
        day = datetime.strptime(v["date"], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        lo, hi = (day + timedelta(hours=4)).timestamp(), (day + timedelta(hours=37)).timestamp()
        for i, s in enumerate(found):
            if lo <= s["start"] <= hi and s["last"] - s["start"] <= v["duration"] + 900:
                pairs.append((abs(v["duration"] - (s["last"] - s["start"])), s["start"], v["youtube"], i))
    out, used = {}, set()
    for _, _, vid, i in sorted(pairs):
        if vid not in out and i not in used:
            out[vid] = found[i]
            used.add(i)
    return out


def main():
    every = "--all" in sys.argv
    have = load_json(SESSIONS, {}) if not every else {}
    old = [s for s in have.get("sessions", [])]
    since = FIRST if every or not old else max(FIRST, have["through"] - 3 * 86400)
    now = int(time.time())
    fresh = sessions(windows(since, now))
    # Keep what was read before the re-read window; the window's sessions come from this read.
    merged = [s for s in old if s["start"] < since - 3600] + fresh
    merged.sort(key=lambda s: s["start"])
    SESSIONS.write_text(json.dumps({"through": now, "sessions": merged}, indent=0), encoding="utf8")
    vods = load_json(ROOT / "data" / "vods.json", [])
    got = match(vods, merged)
    OUT.write_text(json.dumps({k: {"start": s["start"], "spread": s["spread"], "n": s["n"]} for k, s in sorted(got.items())}, indent=1), encoding="utf8")
    print(f"{len(merged)} sessions from !live ({len(fresh)} read now); {len(got)} of {len(vods)} videos matched")


if __name__ == "__main__":
    main()
