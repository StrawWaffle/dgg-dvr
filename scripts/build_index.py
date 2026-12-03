"""Build site/data/vods.json (and copies of destiny.gg's emote and flair lists).

    python -I scripts/build_index.py [--all] [video id ...]

Takes data/vods.json from match.py. A video gets its start time from Kick when
its length matched a Kick VOD to the second, otherwise from chat (sync_check)
when it has captions. Videos named on the command line are timed from chat
even without a Kick match; with --all every video with captions is; with no
names, only those inside Kick's window are. Re-uploads of the same stream (same
date, length within 3 s) are listed once.
Chat timings are kept in data/timing.json so each video is measured once.
"""
import json
import re
import sys
from datetime import datetime

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, get, load_json
import sync_check

# OmniBased also archives other channels; their titles carry their handle after the date.
OTHER_CHANNELS = {"dariusirl", "hasanabi", "connorpoints", "faetheewell", "radiantsol"}
LAG = 5  # chat's echoes start this many seconds after the frame (measured on Kick-timed VODs: +4, +6)
STRONG = 20
OCR_LAG = 6  # the on-screen chat shows a message this long after it was sent (Kick-timed streams: 3-8 s, mostly 6)  # an hour's own answer counts as a correction from this strength up


SHEET = load_json(ROOT / "data" / "lwod.json", {})  # scripts/lwod_sheet.py
ARCHIVE = load_json(ROOT / "data" / "lwod-archive.json", {})  # scripts/lwod_archive.py: 2022-2025
# What was published last time: chapters taken from caption files that a later run may not have
# (the updater container has no copy of the older captions) stay as they were.
PREVIOUS = {v["id"]: v["chapters"] for v in load_json(ROOT / "site" / "data" / "vods.json", [])}
LIVE = load_json(ROOT / "data" / "live.json", {})  # scripts/live_starts.py: go-live from chat's !live replies
DATES = {}


def tidy(ch):
    """The sheet's empty template rows (a subject, no topic, no time) come through as a pile of
    chapters at 0:00: there, keep only those with a topic (or the first, if none has one).
    Also drop an END that isn't last, and exact repeats."""
    if not ch:
        return ch
    at0 = [c for c in ch if c[0] == 0]
    keep0 = [c for c in at0 if ": " in c[1] and not c[1].endswith(": END")] or at0[:1]
    out, seen = [], set()
    last = max(t for t, _ in ch)
    for c in keep0 + [c for c in ch if c[0] != 0]:
        if (c[0], c[1]) in seen or (c[1].split(": ")[-1].strip() == "END" and c[0] != last):
            continue
        seen.add((c[0], c[1]))
        out.append(c)
    return out


def chapters(video):
    return tidy(_chapters(video))


def _chapters(video):
    """The LWOD breakdown: from the sheet itself (lwod_sheet.py), the archived 2022-2025
    sheets (lwod_archive.py), else vyneer.me's copy of it,
    else the chapters OmniBased writes into the description (from the same sheet)."""
    if SHEET.get(video):
        return SHEET[video]
    if ARCHIVE.get(video):
        return ARCHIVE[video]
    if DATES.get(video, "9999") < "2026":  # vyneer has nothing for the older re-uploads
        return PREVIOUS.get(video, [])
    try:
        rows = json.loads(get(f"https://vyneer.me/tools/lwod?v={video}", pace=3))
    except Exception:
        rows = []
    out = []
    for r in rows if isinstance(rows, list) else []:
        subject, topic = (r.get("subject") or "").strip(), (r.get("topic") or "").strip()
        if "time" in r and (subject or topic):
            out.append([int(r["time"]), f"{subject}: {topic}" if subject and topic else subject or topic])
    if out:
        return sorted(out)
    p = sync_check.CAPTIONS / f"{video}.en.json"
    if not p.exists():
        p = sync_check.CAPTIONS / f"{video}.en.missing.json"
    info = (load_json(p) or {}).get("info") or {}
    out = []
    for line in (info.get("description") or "").splitlines():
        m = re.match(r"(?:(\d+):)?(\d+):(\d\d)\s+(.+)", line.strip())
        if m:
            out.append([int(m[1] or 0) * 3600 + int(m[2]) * 60 + int(m[3]), m[4]])
    return out or PREVIOUS.get(video, [])


def main():
    vods = load_json(ROOT / "data" / "vods.json")
    timing_path = ROOT / "data" / "timing.json"
    timing = load_json(timing_path, {})
    screen = load_json(ROOT / "data" / "ocr_timing.json", {})  # scripts/ocr_time.py, for videos with no captions
    every = "--all" in sys.argv
    wanted = {a for a in sys.argv[1:] if not a.startswith("--")}
    seen = {}
    unique = []
    for v in vods:  # one per stream: OmniBased re-uploaded some streams
        key = next((k for k in seen if k[0] == v["date"] and abs(k[1] - v["duration"]) <= 3), None)
        if key is None:
            seen[(v["date"], v["duration"])] = v
            unique.append(v)
        elif v["kick"] and not seen[key]["kick"]:
            unique[unique.index(seen[key])] = v
            seen[key] = v
    vods = [v for v in unique if (re.match(r"\s*\d{4}[- ]\d\d[- ]\d\d\s+(\S+)", v["title"]) or [None, ""])[1].lower() not in OTHER_CHANNELS]
    kick_from = min((v["date"] for v in vods if v["kick"]), default="9999")
    out = []
    DATES.update({v["youtube"]: v["date"] for v in vods})
    for v in vods:
        vid = v["youtube"]
        has_captions = (sync_check.CAPTIONS / f"{vid}.en.json").exists()
        kick = int(datetime.fromisoformat(v["kick"]["start"].replace("Z", "+00:00")).timestamp()) if v["kick"] else None
        if has_captions and vid not in timing and (every or vid in wanted or (not wanted and (v["date"] >= kick_from or vid in LIVE))):
            print("timing", vid, v["title"][:50], file=sys.stderr, flush=True)
            try:
                timing[vid] = sync_check.measure(vid, kick or v.get("broadcast") or LIVE.get(vid, {}).get("start"))
            except Exception as e:  # one bad video shouldn't stop the run
                print("  failed:", e, file=sys.stderr, flush=True)
                continue
            timing_path.write_text(json.dumps(timing, indent=1), encoding="utf8")
        t = timing.get(vid)
        if kick:
            start, source = kick, "kick"
        elif t and t["z"] >= 50:
            start, source = t["onset"] - LAG, "chat"
        elif screen.get(vid, {}).get("start"):
            start, source = int(screen[vid]["start"] + OCR_LAG), "screen"
        elif LIVE.get(vid):
            start, source = LIVE[vid]["start"], "live"  # go-live; right unless the upload was trimmed
        else:
            continue
        # Drift and cuts: each strong hour's own answer, as seconds to add at that point of the video.
        fixes = []
        if source == "screen":
            fixes = [[p["t"], int(p["start"] + OCR_LAG - start)] for p in screen[vid]["points"]]
        elif t:
            base = t["onset"] - LAG - start
            fixes = [[h * 3600 + 1800, base + o] for h, o, z in t["hours"] if o is not None and z >= STRONG]
        out.append({"id": vid, "title": v["title"], "date": v["date"], "duration": v["duration"],
                    "start": start, "source": source, "fixes": fixes, "chapters": chapters(vid)})
    # Re-uploads and parts of a stream: once timed, a video that lies inside a longer one (within
    # 10 min at each end) is the same stream again. Keep the longest; on a tie Kick, chat, screen, !live.
    rank = {"kick": 0, "chat": 1, "screen": 2, "live": 3}
    kept = []
    for x in sorted(out, key=lambda x: (-x["duration"], rank[x["source"]])):
        if not any(k["start"] - 600 <= x["start"] and x["start"] + x["duration"] <= k["start"] + k["duration"] + 600 for k in kept):
            kept.append(x)
    out = kept
    out.sort(key=lambda x: -x["start"])
    site = ROOT / "site" / "data"
    site.mkdir(parents=True, exist_ok=True)
    (site / "vods.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf8")
    for name in ("emotes", "flairs"):
        (site / f"{name}.json").write_bytes(get(f"https://cdn.destiny.gg/{name}/{name}.json", cache=False))
    print(f"{len(out)} videos with a start time ({sum(1 for x in out if x['source'] == 'kick')} from Kick, "
          f"{sum(1 for x in out if x['source'] == 'chat')} from chat, {sum(1 for x in out if x['source'] == 'live')} from !live)")
    for x in out:
        print(f"  {x['date']} {x['id']} {x['source']:4} fixes={[f[1] for f in x['fixes']]}")


if __name__ == "__main__":
    main()
