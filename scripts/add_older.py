"""Add OmniBased's public uploads of older streams to data/vods.json.

    python -I scripts/add_older.py LISTING.tsv [FIRST_YEAR] [LAST_YEAR]

LISTING is a channel listing as tab-separated `id, duration in seconds, title`, e.g.
`yt-dlp --flat-playlist --print "%(id)s\t%(duration)s\t%(title)s" <channel>/videos`
(data/cache/channel.tsv, 2 Dec 2026). Videos already listed are left alone. Years default
to 2022-2025: vyneer's chat and the archive's !live replies start in 2022.
"""
import json
import sys

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, load_json, title_date

VODS = ROOT / "data" / "vods.json"


def main():
    listing = sys.argv[1]
    first, last = (sys.argv[2:4] + ["2022", "2025"][len(sys.argv[2:4]):])[:2]
    vods = load_json(VODS, [])
    have = {v["youtube"] for v in vods}
    added = 0
    for line in open(listing, encoding="utf8"):
        if line.startswith("#") or not line.strip():
            continue
        vid, dur, title = line.rstrip("\n").split("\t", 2)
        date = title_date(title)
        if vid in have or not date or not (first <= date[:4] <= last) or not dur.isdigit() or int(dur) < 600:
            continue
        vods.append({"youtube": vid, "title": title, "date": date, "duration": int(dur), "kick": None, "ambiguous": False})
        have.add(vid)
        added += 1
    vods.sort(key=lambda v: (v["date"], v["youtube"]))
    VODS.write_text(json.dumps(vods, indent=1), encoding="utf8")
    print(f"added {added}; {len(vods)} videos listed")


if __name__ == "__main__":
    main()
