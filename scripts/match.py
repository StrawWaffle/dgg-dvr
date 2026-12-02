"""Test 1: match OmniBased uploads to Kick VODs to get each stream's start time.

    python -I scripts/match.py [videos.tsv]

videos.tsv is an index of OmniBased's 2026 uploads (id, stream date, upload
date, duration, title). Newer uploads come from the channel's RSS feed, and
their lengths from the watch page, 15 s apart. Writes data/vods.json.
"""
import json
import re
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timedelta, timezone

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, get, title_date

CHANNEL = "UClt_id2lCH-wIFjiMWSMCWA"  # OmniBased
TOLERANCE_S = 3


def youtube_videos(tsv):
    vids = {}
    if tsv:
        for line in open(tsv, encoding="utf8"):
            if line.startswith("#") or not line.strip():
                continue
            vid, date, _up, dur, title = line.rstrip("\n").split("\t", 4)
            vids[vid] = {"youtube": vid, "title": title, "date": date, "duration": int(dur)}
    feed = ET.fromstring(get(f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL}", cache=False))
    ns = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015"}
    for e in feed.findall("a:entry", ns):
        vid = e.find("yt:videoId", ns).text
        title = e.find("a:title", ns).text
        date = title_date(title)
        if vid in vids or not date:
            continue
        page = get(f"https://www.youtube.com/watch?v={vid}", pace=15).decode("utf8", "replace")
        m = re.search(r'"lengthSeconds":"(\d+)"', page)
        if m:
            vids[vid] = {"youtube": vid, "title": title, "date": date, "duration": int(m[1])}
    return list(vids.values())


def kick_vods():
    data = json.loads(get("https://kick.com/api/v2/channels/destiny/videos", cache=False))
    out = []
    for v in data:
        start = datetime.strptime(v["start_time"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        out.append({"start": start, "duration": v["duration"] / 1000, "uuid": v["video"]["uuid"], "title": v["session_title"]})
    return out


def main():
    vids = youtube_videos(sys.argv[1] if len(sys.argv) > 1 else None)
    kicks = kick_vods()
    oldest_kick = min(k["start"] for k in kicks)
    for v in vids:
        d = datetime.strptime(v["date"], "%Y-%m-%d").replace(tzinfo=timezone.utc)
        hits = [k for k in kicks
                if abs(k["duration"] - v["duration"]) <= TOLERANCE_S
                and timedelta(days=-1) <= k["start"] - d <= timedelta(days=2)]
        v["kick"] = None
        v["ambiguous"] = len(hits) > 1
        if len(hits) == 1:
            k = hits[0]
            v["kick"] = {"start": k["start"].strftime("%Y-%m-%dT%H:%M:%SZ"), "duration": k["duration"], "uuid": k["uuid"]}
    vids.sort(key=lambda v: (v["date"], v["youtube"]))
    (ROOT / "data").mkdir(exist_ok=True)
    (ROOT / "data" / "vods.json").write_text(json.dumps(vids, indent=1), encoding="utf8")

    # Report
    window = [v for v in vids if v["date"] >= (oldest_kick - timedelta(days=1)).strftime("%Y-%m-%d")]
    print(f"OmniBased videos: {len(vids)}; Kick list: {len(kicks)} VODs from {oldest_kick:%Y-%m-%d}")
    print(f"Inside Kick's window: {len(window)}, matched {sum(1 for v in window if v['kick'])}")
    for v in window:
        k = v["kick"]
        print(f"  {v['date']} {v['youtube']} {v['duration']:>6}s  ->  {k['start'] if k else ('AMBIGUOUS' if v['ambiguous'] else 'no match')}  {v['title'][:50]}")
    unmatched_kick = [k for k in kicks if not any(v["kick"] and v["kick"]["uuid"] == k["uuid"] for v in vids)]
    print(f"Kick VODs with no OmniBased upload: {len(unmatched_kick)}")
    for k in unmatched_kick:
        print(f"  {k['start']:%Y-%m-%d %H:%M} {k['duration']:>8.0f}s {k['title'][:50]}")
    months = Counter(v["date"][:7] for v in vids)
    have = Counter(v["date"][:7] for v in vids if v["kick"])
    print("By month (videos / with a start time):", ", ".join(f"{m} {months[m]}/{have[m]}" for m in sorted(months)))


if __name__ == "__main__":
    main()
