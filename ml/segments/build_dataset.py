"""Per-minute training data for the stream-segment classifier (an offline experiment, ml/segments/README.md).

    ARCHIVE_URL=http://<archive>:8791 python -I ml/segments/build_dataset.py [--limit N]

For every Destiny YouTube stream in site/data/vods.json that has both LWOD chapters (the breakdown
sheet's rows) and a transcript (data/transcripts/<id>.txt), one row per minute of the upload:

    k      the chapter kind covering the minute's middle, as src/lib/kinds.ts names them, or None
    label  the chapter's own text ("Watching: Ethan Memes")
    said   the transcript's words in that minute
    chat   chat's messages in that minute (at most CHAT_TEXT of them, evenly picked), joined by newlines
    n      chat messages, people, links, messages tagging Destiny, questions, all caps, commands (!...)

Chat comes from the dgg-archive API (scripts/archive.py), by the stream's start time. Written to
data/cache/segments/<id>.json, so a rerun only fetches streams it doesn't have. Then
`--events` adds chat's events and Destiny's own messages to each minute (add_events).
"""
import json
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import archive  # noqa: E402

OUT = ROOT / "data" / "cache" / "segments"
CHAT_TEXT = 120  # messages a minute kept as text; the counts use all of them

# src/lib/kinds.ts, in order (the first that matches the label before the colon wins).
KINDS = [
    ("Watching", r"^(watching|ipad|meme|media)"),
    ("Links", r"^(clicking links|links|r/lsf|reddit)"),
    ("Talking", r"^(talking w|convo w|call-ins|call ins)"),
    ("Event", r"^(events?|debate)"),
    ("Gaming", r'^"?gaming'),
    ("Reading", r"^(research|reading)"),
    ("Slop", r"slop"),
    ("Chatting", r"^(chatting|tangent|\?\?\?)"),
    ("AFK", r"^afk"),
    ("Other", r"."),
]
KIND_RE = [(n, re.compile(p, re.I)) for n, p in KINDS]


def kind(label):
    m = re.match(r"^([^:]{1,30}):", label)
    if not m:
        return None
    p = m[1].strip()
    return next((n for n, r in KIND_RE if r.search(p)), None)


LINK = re.compile(r"https?://|www\.", re.I)
TAG = re.compile(r"\b(destiny|steven|dgg)\b", re.I)


def minutes(v, transcript, chat):
    n = int(v["duration"] // 60)
    chapters = sorted(v.get("chapters") or [])
    said = [[] for _ in range(n)]
    for line in transcript.splitlines():
        t, _, words = line.partition("\t")
        if t.isdigit() and int(t) // 60 < n:
            said[int(t) // 60].append(words)
    msgs = [[] for _ in range(n)]
    for ts, nick, text in chat:
        m = (ts - v["start"]) // 60
        if 0 <= m < n:
            msgs[m].append((nick, text))
    rows, c = [], 0
    for m in range(n):
        mid = m * 60 + 30
        while c + 1 < len(chapters) and chapters[c + 1][0] <= mid:
            c += 1
        label = chapters[c][1] if chapters and chapters[c][0] <= mid else ""
        ms = msgs[m]
        texts = [t for _, t in ms]
        step = max(1, len(texts) // CHAT_TEXT)
        rows.append({
            "k": kind(label) if label else None,
            "label": label,
            "said": " ".join(said[m]),
            "chat": "\n".join(texts[::step][:CHAT_TEXT]),
            "n": [len(ms), len({u for u, _ in ms}), sum(bool(LINK.search(t)) for t in texts),
                  sum(bool(TAG.search(t)) for t in texts), sum(t.rstrip().endswith("?") for t in texts),
                  sum(len(t) > 5 and t.isupper() for t in texts), sum(t.startswith("!") for t in texts)],
        })
    return rows


EVENTS = ["MUTE", "BAN", "DEATH", "DONATION", "SUBSCRIPTION", "POLLSTART", "PIN", "BROADCAST", "SUBONLY"]


def add_events():
    """Second pass (--events): chat's moderation and other events, and Destiny's own messages, per
    minute: "ev" counts in EVENTS order, "evtext" the words of deaths, pins, polls and broadcasts
    (deaths name what got someone killed: "tried to offer advice during League"), "dn" his messages.
    Sub-only switches count when the archive has them."""
    files = sorted(OUT.glob("*.json"))
    for i, f in enumerate(files):
        d = json.loads(f.read_text(encoding="utf8"))
        if d["rows"] and "ev" in d["rows"][0]:
            continue
        lo, hi = d["start"], d["start"] + len(d["rows"]) * 60
        try:
            evs, at = [], lo
            while True:
                body = archive._get("/events", **{"from": at, "to": hi, "limit": 5000})
                batch = body.get("events", [])
                evs += batch
                if len(batch) < 5000:
                    break
                at = max(archive.unix(e["ts"]) for e in batch)
            mine = archive.messages(lo, hi, nick="Destiny")
        except Exception as e:
            print(f"{f.stem}: events failed ({e!r})"[:200], flush=True)
            continue
        n = len(d["rows"])
        for r in d["rows"]:
            r["ev"], r["evtext"], r["dn"] = [0] * len(EVENTS), "", 0
        texts = [[] for _ in range(n)]
        for e in evs:
            m = (archive.unix(e["ts"]) - lo) // 60
            if not 0 <= m < n or e.get("type") not in EVENTS:
                continue
            d["rows"][m]["ev"][EVENTS.index(e["type"])] += 1
            if e["type"] in ("DEATH", "PIN", "POLLSTART", "BROADCAST") and e.get("text"):
                texts[m].append(e["text"])
        for ts, _, _ in mine:
            m = (ts - lo) // 60
            if 0 <= m < n:
                d["rows"][m]["dn"] += 1
        for r, t in zip(d["rows"], texts):
            r["evtext"] = "\n".join(t)
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(d), encoding="utf8")
        os.replace(tmp, f)
        print(f"{i + 1}/{len(files)} {f.stem}: {len(evs)} events, {len(mine)} of his messages", flush=True)


def main():
    if "--events" in sys.argv:
        return add_events()
    limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else None
    OUT.mkdir(parents=True, exist_ok=True)
    vods = json.loads((ROOT / "site" / "data" / "vods.json").read_text(encoding="utf8"))
    tdir = ROOT / "data" / "transcripts"
    todo = [v for v in vods if v.get("chapters") and v.get("start") and v.get("duration")
            and (tdir / f"{v['id']}.txt").exists()]
    todo.sort(key=lambda v: -v["start"])
    if limit:
        todo = todo[:limit]
    print(f"{len(todo)} streams with chapters and a transcript", flush=True)
    for i, v in enumerate(todo):
        out = OUT / f"{v['id']}.json"
        if out.exists():
            continue
        t0 = time.time()
        try:
            chat = archive.messages(v["start"], v["start"] + int(v["duration"]))
        except Exception as e:
            print(f"{v['id']}: chat failed ({e!r})"[:200], flush=True)
            continue
        rows = minutes(v, (tdir / f"{v['id']}.txt").read_text(encoding="utf8"), chat)
        tmp = out.with_suffix(".tmp")
        tmp.write_text(json.dumps({"id": v["id"], "date": v.get("date"), "start": v["start"], "rows": rows}), encoding="utf8")
        os.replace(tmp, out)
        print(f"{i + 1}/{len(todo)} {v['date']} {v['id']}: {len(rows)} min, {len(chat)} msgs, {time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    main()
