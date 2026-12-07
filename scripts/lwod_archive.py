"""data/lwod-archive.json: LWOD chapters for 2022-2025 from the community's archived sheets.

    python -I scripts/lwod_archive.py [--refresh]

The Last Week on Destiny archive keeps a public Drive folder per year with a
spreadsheet per month (data/cache/lwod-archive-months.json: {"YEAR|name": sheet id},
listed from the folders below). Each weekly tab lists streams: a row with the date and
the stream's title, then one row per segment with its time into the VOD.

The sheets link Destiny's own VODs, which are gone; OmniBased's re-uploads start at the
same point (checked on 2026: the sheet's ?t= lines up with offset 0). So each sheet
stream is matched to an upload in data/vods.json:
  1. the original video ID, which OmniBased's 2022 titles end with;
  2. else the title (or its start, as OmniBased cuts long ones), on a date within 2 days
     of the sheet's (sheet dates often have day and month swapped, so both readings count).
Chapters that run past the upload's length are dropped with the stream.

Writes {OmniBased video id: [[seconds, "Subject: Topic"], ...]}, and where each chapter's row is
to data/lwod-archive-rows.json ({video: [[seconds, sheet id, tab gid, row]]}, as lwod_sheet.py).
"""
import json
import re
import sys
import urllib.request
import html
import time
from datetime import date, timedelta
from difflib import SequenceMatcher

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, load_json
import lwod_sheet as L

MONTHS = ROOT / "data" / "cache" / "lwod-archive-months.json"
OUT = ROOT / "data" / "lwod-archive.json"
ROWS = ROOT / "data" / "lwod-archive-rows.json"
YEARS = {"2022": "1KlalQBqcEo6x2a9D4a6CRPxe4Vlvv4BO", "2023": "1PZZStlbo9zjqujgFSm_yHp7J-RCx07mv",
         "2024": "1NoiEhxjkQzwEH2VGNp7xFUXEWaqxkV5X", "2025": "1phHjpp_z7I1l1X6W9ZautOfy-DEd9DYX"}
EXCEL = date(1899, 12, 30)
SOURCE = re.compile(r"(?:youtu\.be/|[?&]v=)([\w-]{11})")
HMS = re.compile(r"[?&]t=(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?(?:$|&|\s)")


def list_months():
    months = {}
    for y, fid in YEARS.items():
        req = urllib.request.Request(f"https://drive.google.com/embeddedfolderview?id={fid}", headers={"User-Agent": "Mozilla/5.0"})
        page = urllib.request.urlopen(req, timeout=30).read().decode()
        for h, t in re.findall(r'<a href="([^"]+)"[^>]*>.*?flip-entry-title">(.*?)</div>', page, re.S):
            m = re.search(r"/spreadsheets/d/([\w-]+)", h)
            if m:
                months[f"{y}|{html.unescape(t)}"] = m[1]
        time.sleep(3)
    MONTHS.write_text(json.dumps(months, indent=1), encoding="utf8")
    return months


def dates(cell, year):
    """Every date the cell could mean: Excel serials and dd/mm/yy text, both ways round."""
    out = set()
    try:
        d = EXCEL + timedelta(days=int(float(cell)))
        out.add(d)
        if d.day <= 12:
            out.add(date(d.year, d.day, d.month))
    except (ValueError, OverflowError):
        m = re.match(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$", cell)
        if m:
            a, b, y = int(m[1]), int(m[2]), int(m[3]) % 100 + 2000
            for d, mo in ((a, b), (b, a)):
                try:
                    out.add(date(y, mo, d))
                except ValueError:
                    pass
    return {d for d in out if str(d.year) == year}


def seconds(t_cell, link, start):
    for src in (t_cell, link):
        m = HMS.search(src or "")
        if m and any(m.groups()):
            return int(int(m[1] or 0) * 3600 + int(m[2] or 0) * 60 + float(m[3] or 0))
    try:
        f = float(start)
        if 0 <= f < 1:
            return round(f * 86400)
    except (TypeError, ValueError):
        pass
    return None


def streams(z, strings, year):
    """[{dates, title, sources, chapters}] from every weekly tab, in sheet order."""
    out = []
    for name, path, rels in L.sheets(z)[1:]:
        rows = {}
        for ref, (text, link) in L.cells(z, path, rels, strings).items():
            col, r = L.split(ref)
            rows.setdefault(r, {})[col] = (text.strip(), link)
        head = {t.lower(): c for c, (t, _) in rows.get(1, {}).items() if t}
        cd, cs, ct = head.get("date"), head.get("subject"), head.get("topic")
        cstart = head.get("timestamp") or head.get("start time")
        cq = head.get("?t=")
        clink = head.get("link to youtube vod") or head.get("link to vod")
        cgame = head.get("game")
        if not (cd and ct and cstart):
            continue
        title_col = cstart  # the stream's title sits next to its date
        cur = None
        for r in sorted(rows)[1:]:
            row = rows[r]
            get = lambda c: row.get(c, ("", None)) if c else ("", None)
            d = dates(get(cd)[0], year)
            title = get(title_col)[0]
            if d and title and not re.fullmatch(r"[\d.E-]+", title):
                cur = {"dates": d, "title": title, "sources": set(), "chapters": [], "refs": {}}
                out.append(cur)
                continue
            if not cur:
                continue
            ltext, llink = get(clink)
            for s in (ltext, llink):
                m = SOURCE.search(s or "")
                if m:
                    cur["sources"].add(m[1])
            subject, topic = get(cs)[0], get(ct)[0]
            if not topic and not subject:
                continue
            if not subject and cgame and get(cgame)[0] and not topic:
                subject = get(cgame)[0]
            t = seconds(get(cq)[0], llink or ltext, get(cstart)[0])
            if t is None:
                continue
            label = f"{subject}: {topic}" if subject and topic and subject.lower() != topic.lower() else subject or topic
            cur["chapters"].append([t, label])
            cur["refs"].setdefault(t, (name, r))
    return [s for s in out if s["chapters"]]


def norm(s):
    s = re.sub(r"^\s*\d{4}[- ]\d\d[- ]\d\d\s+(destiny\s+)?", "", s, flags=re.I)
    s = re.sub(r"\s[\w-]{11}$|!vpn\S*|\s+", " ", s, flags=re.I)
    return re.sub(r"[^a-z0-9 ]", "", s.lower()).strip()


def match(found, vods):
    by_source = {}
    for v in vods:
        m = re.search(r"\s([\w-]{11})$", v["title"])
        if m:
            by_source[m[1]] = v
    by_date = {}
    for v in vods:
        by_date.setdefault(v["date"], []).append(v)
    pairs, out = [], {}
    for i, s in enumerate(found):
        hit = next((by_source[x] for x in s["sources"] if x in by_source), None)
        if hit:
            pairs.append((-2.0, i, hit["youtube"]))
            continue
        near = {str(d + timedelta(days=k)) for d in s["dates"] for k in (-2, -1, 0, 1, 2)}
        st = norm(s["title"])
        for day in near:
            for v in by_date.get(day, []):
                vt = norm(v["title"])  # OmniBased's titles are often the sheet's, cut short
                r = max(SequenceMatcher(None, st, vt).ratio(), SequenceMatcher(None, st[:len(vt)], vt).ratio())
                exact_day = day in {str(d) for d in s["dates"]}
                if r >= 0.7 or (exact_day and r >= 0.55):
                    pairs.append((-r - (0.05 if exact_day else 0), i, v["youtube"]))
    used_s, used_v = set(), set()
    for score, i, vid in sorted(pairs):
        if i not in used_s and vid not in used_v:
            out[vid] = (i, score)
            used_s.add(i)
            used_v.add(vid)
    return out


def main():
    months = load_json(MONTHS, {}) if "--refresh" not in sys.argv else {}
    months = months or list_months()
    vods = [v for v in load_json(ROOT / "data" / "vods.json", []) if v["date"] < "2026"]
    dur = {v["youtube"]: v["duration"] for v in vods}
    found = []
    for key, sid in sorted(months.items()):
        z = L.workbook(sid, "--refresh" not in sys.argv)
        got = streams(z, L.shared(z), key.split("|")[0])
        for s in got:
            s["sid"] = sid
        found += got
    got = match(found, vods)
    out, long = {}, 0
    for vid, (i, score) in got.items():
        ch = sorted({t: [t, label] for t, label in reversed(found[i]["chapters"])}.values())
        if ch[-1][0] > dur[vid] + 120:
            long += 1
            continue
        out[vid] = ch
    rows, gids = {}, {}
    for vid in out:
        s = found[got[vid][0]]
        if s["sid"] not in gids:
            try:
                gids[s["sid"]] = L.tab_gids(s["sid"])
            except OSError as e:
                print(f"{s['sid']}: no tab ids ({e})")
                gids[s["sid"]] = {}
        rows.update(L.row_refs({vid: s["refs"]}, s["sid"], gids[s["sid"]]))
    ROWS.write_text(json.dumps(dict(sorted(rows.items())), separators=(",", ":")), encoding="utf8")
    OUT.write_text(json.dumps(dict(sorted(out.items())), separators=(",", ":"), ensure_ascii=False), encoding="utf8")
    for y in ("2022", "2023", "2024", "2025"):
        n_s = sum(1 for s in found if min(s["dates"]).year == int(y))
        n_v = sum(1 for v in vods if v["date"][:4] == y)
        n_o = sum(1 for v in vods if v["date"][:4] == y and v["youtube"] in out)
        print(f"{y}: {n_s} sheet streams, {n_o} of {n_v} uploads with chapters")
    print(f"{len(found)} sheet streams, {len(got)} matched, {long} dropped for running past the upload; {len(out)} written")
    return out, found, got


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf8")
    main()
