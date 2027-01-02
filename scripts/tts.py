"""site/data/tts/<month>.json: when each donation was read out on stream by destiny.gg's TTS player, for the
replay's card. That's often not when chat showed it: the streamer pauses the player, and lets the queue play later.

A row is [unix time, seconds, donor, cents, text, its number on destiny.gg/tts] and 1 when the donor wasn't signed in and typed the name
themselves. A message that was paused has a row for each part. Donor and words are chat's own (site/data/events);
a donation chat didn't show, or not yet, has no name.

From the owner's dgg-archive (ARCHIVE_URL, GET /tts), whose live recorder has followed the player since 1 Jan 2027.
A run reads the last DAYS days again. Before that, once and by hand, destiny.gg's public TTS pages (27 Jul to
31 Dec 2026), which only say when a message started: it ends at its length, or where the next one starts.

  python -I scripts/tts.py [<corpus.jsonl>]
"""
import json
import os
import sys
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import events

OUT = events.ROOT / "site" / "data" / "tts"
FIRST = datetime(2027, 1, 1, tzinfo=timezone.utc)
DAYS = 4


def stamp(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def plays(changes):
    """[start, seconds, recording, cents, text] for every stretch a message was heard."""
    out, heard = [], defaultdict(float)
    for c, after in zip(changes, [*changes[1:], None]):
        item = c.get("item") or {}
        m = events.CLIP.match(item.get("audioUrl") or "")
        if c.get("status") != "playing" or c.get("enabled") is False or not m:
            continue
        at, length = stamp(c["at"]), (item.get("durationMs") or 0) / 1000
        left = length - heard[m[1]]
        if left <= 0.5:  # started over
            heard[m[1]], left = 0.0, length
        secs = min(left, stamp(after["at"]) - at) if after else left
        if secs <= 0:
            continue
        heard[m[1]] += secs
        out.append([at, secs, m[1], int(item.get("amount") or 0), item.get("message") or ""])
    return out


def old_plays(corpus):
    """The same from the TTS pages' records, each cut off where the next one starts."""
    from linkers_events import eastern
    got = []
    for c in corpus:
        m = events.CLIP.match(c.get("audio_url") or "")
        if m and c.get("played_at"):
            cents = round(float((c.get("amount") or "0").strip("$").replace(",", "")) * 100)
            got.append([eastern(c["played_at"]), (c.get("duration_ms") or 0) / 1000, m[1], cents, c.get("message") or ""])
    got.sort(key=lambda p: p[0])
    for p, after in zip(got, got[1:]):
        p[1] = min(p[1], after[0] - p[0])
    return [p for p in got if p[1] > 0]


def donations():
    """Chat's row for each recording."""
    out = {}
    for path in events.OUT.glob("20??-??-??.json"):
        for r in json.loads(path.read_text(encoding="utf8")):
            if r[1] == "donation" and r[6]:
                out[r[6]] = r
    return out


def rows(got, shown):
    out = []
    for at, secs, clip, cents, text in got:
        d = shown.get(clip)
        row = [round(at, 1), round(secs, 1), d[2] if d else "", d[5] if d else cents, (d[4] if d else text).strip(), int(clip.split("-")[0])]
        out.append(row + [1] if d and len(d) > 7 and d[7] else row)
    return out


def write(new, since):
    """Puts these in the months' files, in place of what they had from `since` on."""
    OUT.mkdir(parents=True, exist_ok=True)
    month = lambda r: datetime.fromtimestamp(r[0], timezone.utc).strftime("%Y-%m")
    months = defaultdict(list)
    for r in new:
        months[month(r)].append(r)
    for path in OUT.glob("20??-??.json"):
        if path.stem >= month([since]):
            months[path.stem] += [r for r in json.loads(path.read_text(encoding="utf8")) if r[0] < since]
    for name, got in months.items():
        got.sort(key=lambda r: r[0])
        (OUT / f"{name}.json").write_text(json.dumps(got, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    (OUT / "months.json").write_text(json.dumps(sorted(p.stem for p in OUT.glob("20??-??.json"))), encoding="utf8")


def main():
    if len(sys.argv) > 1:
        with open(sys.argv[1], encoding="utf8") as f:
            got = [p for p in old_plays([json.loads(l) for l in f]) if p[0] < FIRST.timestamp()]
        for path in OUT.glob("20??-??.json"):
            if path.stem < FIRST.strftime("%Y-%m"):
                path.unlink()
        write(rows(got, donations()), FIRST.timestamp())
        print(f"tts: {len(got)} from before 2027")
        return
    now = datetime.now(timezone.utc)
    since = max(FIRST, now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=DAYS))
    q = urllib.parse.urlencode({"from": since.isoformat(), "to": (now + timedelta(minutes=1)).isoformat()})
    with urllib.request.urlopen(f"{events.BASE}/tts?{q}", timeout=60) as r:
        got = rows(plays(json.load(r)["changes"]), donations())
    write(got, since.timestamp())
    print(f"tts: {len(got)} since {since:%Y-%m-%d}")


if __name__ == "__main__":
    main()
