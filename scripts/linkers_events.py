"""site/data/events for before our own collector: Linkers' log of destiny.gg's chat events.

One-off, by hand (1 Jan 2027). Linkers' 2026 export has events from 6 Jan 2026; pizza (linkers.ooo) is fine
with showing them. This writes every day up to 9 Nov 2026, when our own collector started
(scripts/events.py), and fills 21 Nov, when it missed about 90. No deaths or pins: that log hasn't
them. Names have no flairs here, so they're shown without a colour.

Donations' recordings come from the TTS archive (destiny.gg's public TTS pages, 27 Jul to 18 Dec 2026),
matched by message, donor and time; so does who wasn't signed in ("Anonymous" there). A name is always the one chat showed, never the archive's.

  python -I scripts/linkers_events.py <linkers.jsonl> <corpus.jsonl>

linkers.jsonl: [time, type, nick, text, tier] a line, in order, from the archive's
sources/linkers-2026-flairs/events.parquet.
"""
import json
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

import os
sys.path.insert(0, os.path.dirname(__file__))
import events

GAP = "2026-11-21"
MOD = {"MUTE": "muted", "UNMUTE": "unmuted", "BAN": "banned", "UNBAN": "unbanned"}
SAID = r"(?: \1 said\.\.\. ([\s\S]*))?$"
DONATED = re.compile(r"^(\S+) donated ([\d.,]+)!" + SAID)
SUBBED = re.compile(r"^(\S+) (?:has resubscribed! Active for (\d+) months?\.|is now a .+? subscriber!)" + SAID)
GIFTED = re.compile(r"^(\S+) gifted (\S+) a .+? subscription!" + SAID)
GIFTS = re.compile(r"^(\S+) gifted (\d+) .+? subscription\(s\) to the community!" + SAID)


def text(s):
    return re.sub(r"\s*\r\s*", " ", s or "").strip()


def row(ts, kind, nick, line, tier):
    """One of Linkers' lines as scripts/events.py writes its own, or None."""
    t = events.unix(ts)
    if kind in MOD:
        m = re.match(rf"^(\S+) {MOD[kind]} by (\S+)$", line)
        return [t, kind.lower(), m[2], [], m[1]] if m else None
    if kind == "DONATION" and (m := DONATED.match(line)):
        return [t, "donation", m[1], [], text(m[3]), round(float(m[2].replace(",", "")) * 100), ""]
    if kind == "SUBSCRIPTION" and (m := SUBBED.match(line)):
        return [t, "sub", m[1], [], text(m[3]), int(tier or 1), int(m[2] or 0)]
    if kind == "GIFTSUB" and (m := GIFTED.match(line)):
        return [t, "gift", m[1], [], text(m[3]), int(tier or 1), m[2]]
    if kind == "MASSGIFT" and (m := GIFTS.match(line)):
        return [t, "gifts", m[1], [], text(m[3]), int(tier or 1), int(m[2])]
    return None


def eastern(s):
    m = re.match(r"(.*) (E[DS]T)$", s)
    zone = timezone(timedelta(hours=-4 if m[2] == "EDT" else -5))
    return datetime.strptime(m[1], "%b %d, %Y %I:%M:%S %p").replace(tzinfo=zone).timestamp()


def key(name, message):
    """Donor and words: the log and the TTS page write [voices] and <effects> differently."""
    return name.lower(), re.sub(r"\W+", "", re.sub(r"[\[<][^\]>]*[\]>]", "", message)).lower()


def add_clips(rows, corpus):
    """Each donation's recording: the same donor and words, played when chat showed it (or sent up to two hours before)."""
    at = defaultdict(list)
    for c in corpus:
        m = events.CLIP.match(c["audio_url"] or "")
        if m:
            at[key(c["submitter"], c["message"])].append((eastern(c["submitted_at"]), eastern(c["played_at"]), m[1], c["anonymous"]))
    used = set()
    for r in rows:
        if r[1] != "donation" or r[6]:
            continue
        near = [c for c in at[key(r[2], r[4])] if -120 <= r[0] - c[0] <= 7200 and c[2] not in used]
        if near:
            best = min(near, key=lambda c: abs(r[0] - c[1]))
            r[6] = best[2]
            used.add(r[6])
            if best[3]:
                r.append(1)


def missing(theirs, ours):
    """Their rows that ours doesn't have: the same kind and people within 5 s is the same event."""
    who = lambda r: (r[1], r[2], r[4] if r[1] in ("ban", "unban", "mute", "unmute") else r[6] if r[1] == "gift" else "")
    have = defaultdict(list)
    for r in ours:
        have[who(r)].append(r[0])
    return [r for r in theirs if not any(abs(t - r[0]) <= 5 for t in have[who(r)])]


def main():
    lines = [json.loads(l) for l in open(sys.argv[1], encoding="utf8")]
    corpus = [json.loads(l) for l in open(sys.argv[2], encoding="utf8")]
    rows, odd = [], Counter()
    for l in lines:
        r = row(*l)
        if r:
            rows.append(r)
        else:
            odd[l[1]] += 1
    add_clips(rows, corpus)
    days = defaultdict(list)
    for r in rows:
        days[datetime.fromtimestamp(r[0], timezone.utc).strftime("%Y-%m-%d")].append(r)
    first = events.FIRST.isoformat()
    n = Counter()
    for day, theirs in sorted(days.items()):
        if day > first and day != GAP:
            continue
        ours = json.loads((events.OUT / f"{day}.json").read_text(encoding="utf8")) if day >= first else []
        add = missing(theirs, ours)
        if day == first:  # up to where our own starts
            add = [r for r in add if r[0] < ours[0][0]]
        events.write(day, sorted(ours + add, key=lambda r: r[0]))
        n.update(r[1] for r in add)
        n["with a recording"] += sum(r[1] == "donation" and bool(r[6]) for r in add)
        if day >= first:
            print(day, "ours", len(ours), "added", len(add))
    print("added", dict(n), "| not understood", dict(odd), "|", len(events.index()), "days")


if __name__ == "__main__":
    main()
