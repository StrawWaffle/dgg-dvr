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
from common import ROOT, get, load_json, tidy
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
# Destiny's own Kick recordings while Kick keeps them (scripts/kick_vods.py), and what they told us
# about the streams Kick saved in pieces, kept for after Kick deletes them.
KICK_RECS = sorted((r[1], r[2]) for r in load_json(ROOT / "site" / "data" / "kick-vods.json", []) if r[0] == "destiny")
PARTS_PATH = ROOT / "data" / "kick-parts.json"
PARTS = load_json(PARTS_PATH, {})  # {video: {"start": unix go-live, "joins": [[video time, seconds missing], ...]}}
PART_GAP = 1800  # Kick's recordings of one stream: each starts within this long of the last one's end
DATES = {}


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


def gaps(joins, t):
    """The seconds of the stream missing from the video before video time t (as src/lib/sync.ts)."""
    return sum(g for a, g in joins or [] if t >= a)


def kick_parts(duration, around):
    """A stream Kick saved in pieces (it stopped recording and started again) that the upload joins
    end to end: two or more of Destiny's recordings in a row, the first starting within 6 h of
    `around`, whose lengths add up to the upload's. {"start", "joins"}, or None unless exactly one
    run fits. The joins are where each later part begins in the upload, with the seconds missing."""
    found = []
    for i in range(len(KICK_RECS)):
        if around is not None and abs(KICK_RECS[i][0] - around) > 6 * 3600:
            continue
        total = KICK_RECS[i][1] - KICK_RECS[i][0]
        for j in range(i + 1, len(KICK_RECS)):
            if KICK_RECS[j][0] - KICK_RECS[j - 1][1] > PART_GAP or KICK_RECS[j][0] < KICK_RECS[j - 1][1]:
                break
            total += KICK_RECS[j][1] - KICK_RECS[j][0]
            if abs(total - duration) <= 2 + j - i:  # each length is rounded to the second
                found.append((i, j))
            if total > duration + 60:
                break
    if len(found) != 1:
        return None
    i, j = found[0]
    joins, t = [], 0
    for a in range(i, j):
        t += KICK_RECS[a][1] - KICK_RECS[a][0]
        joins.append([t, KICK_RECS[a + 1][0] - KICK_RECS[a][1]])
    return {"start": KICK_RECS[i][0], "joins": joins}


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
                # !live names the day's stream, which may be another one (two uploads of one date, or the
                # date of the upload): no match within the hour means looking at the whole day.
                if timing[vid]["z"] < 50 and not kick and timing[vid]["lo"] + 7200 == timing[vid]["hi"]:
                    wide = sync_check.measure(vid)
                    if wide["z"] >= 50:
                        timing[vid] = wide
            except Exception as e:  # one bad video shouldn't stop the run
                print("  failed:", e, file=sys.stderr, flush=True)
                continue
            timing_path.write_text(json.dumps(timing, indent=1), encoding="utf8")
        t = timing.get(vid)
        around = kick or v.get("broadcast") or LIVE.get(vid, {}).get("start") or (t and t["onset"])             or int(datetime.fromisoformat(v["date"] + "T18:00:00+00:00").timestamp())
        parts = kick_parts(v["duration"], around) if not kick else None
        if parts:
            PARTS[vid] = parts
        parts = parts or (None if kick else PARTS.get(vid))
        joins = parts["joins"] if parts else []
        if parts:
            start, source = parts["start"], "kick"
        elif kick:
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
            # An hour after a join reads the seconds missing there as chat running late: those are
            # the join's, not a fix. The hour with the join in it is half one, half the other: skipped.
            fixes = [[h * 3600 + 1800, base + o - gaps(joins, h * 3600 + 1800)] for h, o, z in t["hours"]
                     if o is not None and z >= STRONG and not any(h * 3600 <= a < h * 3600 + 3600 for a, _ in joins)]
        x = {"id": vid, "title": v["title"], "date": v["date"], "duration": v["duration"],
             "start": start, "source": source, "fixes": fixes, "chapters": chapters(vid)}
        if joins:
            x["joins"] = joins
        out.append(x)
    # Re-uploads and parts of a stream: once timed, a video that lies inside a longer one (within
    # 10 min at each end) is the same stream again. Keep the longest; on a tie Kick, chat, screen, !live.
    rank = {"kick": 0, "chat": 1, "screen": 2, "live": 3}
    end = lambda x: x["start"] + x["duration"] + gaps(x.get("joins"), x["duration"])
    kept = []
    for x in sorted(out, key=lambda x: (-x["duration"], rank[x["source"]])):
        if not any(k["start"] - 600 <= x["start"] and end(x) <= end(k) + 600 for k in kept):
            kept.append(x)
    out = kept
    out.sort(key=lambda x: -x["start"])
    PARTS_PATH.write_text(json.dumps(dict(sorted(PARTS.items())), indent=1), encoding="utf8")
    site = ROOT / "site" / "data"
    site.mkdir(parents=True, exist_ok=True)
    (site / "vods.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf8")
    print(f"{len(out)} videos with a start time ({sum(1 for x in out if x['source'] == 'kick')} from Kick, "
          f"{sum(1 for x in out if x['source'] == 'chat')} from chat, {sum(1 for x in out if x['source'] == 'live')} from !live)")
    for x in out:
        print(f"  {x['date']} {x['id']} {x['source']:4} fixes={[f[1] for f in x['fixes']]}")


if __name__ == "__main__":
    main()
