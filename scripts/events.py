"""site/data/events/<day>.json: what chat showed between its messages, which vyneer's logs don't have:
deaths, donations (with their TTS recording), subs and gift subs, pinned messages, mutes and bans.

From the owner's dgg-archive (ARCHIVE_URL, GET /events?frame=true), since our own collector started on
9 Nov 2026. A row is [unix time, kind, nick, flairs, text, ...]:

  "death"     text: how
  "donation"  text, cents, recording (r2cdn.destiny.gg/tts/clips/<it>.mp3, "" when it has none), and 1 when the donor wasn't
              signed in and typed the name themselves
  "sub"       text, tier, months in a row
  "gift"      text, tier, who got it
  "gifts"     text, tier, how many
  "pin"       text, at the time it was written: chat doesn't say when it was pinned
  "ban", "unban", "mute", "unmute"  who (nick: by whom; "System": it ran out)

Nothing else of the original message is kept (ids, account dates, what someone was watching).
The archive has a day once its nightly job has run, so a run asks again for the last DAYS days;
--all for everything.

  python -I scripts/events.py [--all]
"""
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "data" / "events"
BASE = os.environ.get("ARCHIVE_URL", "http://api:8000").rstrip("/")
FIRST = date(2026, 11, 9)
DAYS = 4
MIXED = {"2026-11-09", "2026-11-21"}  # days with Linkers' events in them too (scripts/linkers_events.py): kept as they are
TYPES = "DEATH,DONATION,SUBSCRIPTION,GIFTSUB,MASSGIFT,PIN,BAN,UNBAN,MUTE,UNMUTE"
CLIP = re.compile(r"^https://r2cdn\.destiny\.gg/tts/clips/([\w-]+)\.mp3$")


def unix(iso):
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def row(e):
    """The event as the player reads it, or None for one it doesn't show (a pin taken down)."""
    f = json.loads(e.get("frame") or "{}")
    nick, text = f.get("nick"), f.get("data")
    if not nick or not isinstance(text, str):
        return None
    who = f.get("user") or f
    flairs = [x for x in who.get("features") or [] if isinstance(x, str)]
    base = lambda kind: [unix(e["ts"]), kind, nick, flairs, text.strip()]
    kind = e["type"]
    if kind in ("DEATH", "PIN", "BAN", "UNBAN", "MUTE", "UNMUTE"):
        return base(kind.lower()) if text.strip() else None
    if kind == "DONATION":
        m = CLIP.match(f.get("audio") or "")
        guest = [1] if isinstance(f.get("user"), dict) and not f["user"].get("id") else []
        return base("donation") + [int(f.get("amount") or 0), m[1] if m else ""] + guest
    if kind == "SUBSCRIPTION":
        return base("sub") + [int(f.get("tier") or 1), int(f.get("streak") or 0)]
    if kind == "GIFTSUB":
        return base("gift") + [int(f.get("tier") or 1), f.get("giftee") or ""]
    if kind == "MASSGIFT":
        return base("gifts") + [int(f.get("tier") or 1), int(f.get("quantity") or 1)]
    return None


def rows(events):
    """A day's rows in order of time, each once (a pin is sent again when it's pinned again)."""
    out, seen = [], set()
    for e in events:
        r = row(e)
        key = json.dumps(r)
        if r and key not in seen:
            seen.add(key)
            out.append(r)
    return sorted(out, key=lambda r: r[0])


def fetch(day):
    q = urllib.parse.urlencode({"type": TYPES, "from": day.isoformat(), "to": (day + timedelta(days=1)).isoformat(),
                                "order": "asc", "limit": 10000, "frame": "true"})
    with urllib.request.urlopen(f"{BASE}/events?{q}", timeout=60) as r:
        return json.load(r)["events"]


def write(day, got):
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{day}.json").write_text(json.dumps(got, ensure_ascii=False, separators=(",", ":")), encoding="utf8")


def index():
    days = sorted(p.stem for p in OUT.glob("20??-??-??.json"))
    (OUT / "days.json").write_text(json.dumps(days), encoding="utf8")
    return days


def main():
    today = datetime.now(timezone.utc).date()
    day = FIRST if "--all" in sys.argv or not OUT.exists() else max(FIRST, today - timedelta(days=DAYS))
    n = 0
    while day <= today:
        if day.isoformat() in MIXED and (OUT / f"{day}.json").exists():
            day += timedelta(days=1)
            continue
        events = fetch(day)
        if events and not any(e.get("frame") for e in events):
            sys.exit("the archive's /events doesn't give frames: it needs the version with ?frame=true")
        got = rows(events)
        if got:
            write(day, got)
            n += len(got)
        day += timedelta(days=1)
    print(f"events: {n} read, {len(index())} days")


if __name__ == "__main__":
    main()
