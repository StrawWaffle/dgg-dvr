"""data/lwod.json: the Last Week on Destiny breakdown, read from the public sheet itself.

    python -I scripts/lwod_sheet.py [--all]

Each month is its own spreadsheet with a tab per week; its front page links to
the other months. A month is downloaded whole as .xlsx (no Google account
needed) and read with the standard library. Rows that link to a VOD with
?t=<seconds> and have a subject or topic become chapters:
{youtube id: [[seconds, "Subject: Topic"], ...]}. Where each chapter's row is goes to
data/lwod-rows.json: {youtube id: [[seconds, sheet id, tab gid, row]]}, so the player can link
a chapter to its row in the sheet (a tab's gid is only on the sheet's htmlview page).

Without --all only the newest two months are fetched again; older months stay
as last read.
"""
import json
import re
import sys
import zipfile
import io
import xml.etree.ElementTree as ET

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import ROOT, get, load_json, tidy

# December 2026; its front page links every other month, and newer months link back.
START = "1yFOD3KR1BDesNQgjB9IQH7HNTIiPc5u1FswLc90w-P4"
OUT = ROOT / "data" / "lwod.json"
ROWS = ROOT / "data" / "lwod-rows.json"
MONTHS = ROOT / "data" / "lwod-months.json"  # {"2026-12": sheet id}
FIRST_MONTH = "2026-01"  # the index starts in 2026
M = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
VIDEO = re.compile(r"youtu(?:\.be/|be\.com/watch\?v=)([\w-]{11})")


def workbook(sheet_id, cache):
    body = get(f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=xlsx", pace=5, cache=cache)
    return zipfile.ZipFile(io.BytesIO(body))


def sheets(z):
    """[(name, sheet xml path, rels path)] in workbook order."""
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    out = []
    for s in wb.iter(f"{M}sheet"):
        target = rels[s.get(f"{R}id")].lstrip("/")
        path = target if target.startswith("xl/") else "xl/" + target
        out.append((s.get("name"), path, path.replace("worksheets/", "worksheets/_rels/") + ".rels"))
    return out


def tab_gids(sheet_id, cache=True):
    """{tab name as the .xlsx export names it: gid}, from the sheet's htmlview page, which lists every
    tab with its gid. The export drops what Excel doesn't allow in a name (01/12-07/12/2026 is
    0112-07122026 there) and cuts it at 31 characters."""
    page = get(f"https://docs.google.com/spreadsheets/d/{sheet_id}/htmlview", pace=5, cache=cache).decode("utf8", "replace")
    out = {}
    for name, gid in re.findall(r'items\.push\(\{name: "((?:[^"\\]|\\.)*)", pageUrl: "[^"]*?gid=(\d+)', page):
        # The name is a JavaScript string: \/ for /, \xNN for some characters, \" for a quote.
        name = re.sub(r"\\x([0-9a-fA-F]{2})", lambda m: chr(int(m[1], 16)), name).replace("\\/", "/").replace('\\"', '"')
        out[re.sub(r"[\\/?*\[\]:]", "", name)[:31]] = gid
    return out


def row_refs(refs, sheet_id, gids):
    """{video: {seconds: (tab, row)}} -> {video: [[seconds, sheet id, gid, row]]}, tabs without a gid left out."""
    return {v: [[t, sheet_id, gids[tab], r] for t, (tab, r) in sorted(m.items()) if tab in gids] for v, m in refs.items()}


def cells(z, path, rels_path, strings):
    """{cell ref: (text, hyperlink or None)}."""
    root = ET.fromstring(z.read(path))
    links = {}
    if rels_path in z.namelist():
        targets = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read(rels_path))}
        for h in root.iter(f"{M}hyperlink"):
            if h.get(f"{R}id") in targets:
                links[h.get("ref")] = targets[h.get(f"{R}id")]
    out = {}
    for c in root.iter(f"{M}c"):
        v = c.find(f"{M}v")
        t = c.find(f"{M}is")
        text = strings[int(v.text)] if c.get("t") == "s" and v is not None else (
            "".join(x.text or "" for x in t.iter(f"{M}t")) if t is not None else (v.text if v is not None else ""))
        out[c.get("r")] = (text or "", links.get(c.get("r")))
    for ref, link in links.items():
        out.setdefault(ref, ("", link))
    return out


def shared(z):
    if "xl/sharedStrings.xml" not in z.namelist():
        return []
    return ["".join(t.text or "" for t in si.iter(f"{M}t")) for si in ET.fromstring(z.read("xl/sharedStrings.xml"))]


def split(ref):
    m = re.match(r"([A-Z]+)(\d+)", ref)
    return m[1], int(m[2])


def linked_sheets(z, strings):
    """Spreadsheet ids the front page links from month names ("Jan", "Feb", ...). The grid's year
    cells only link Drive folders, so each linked sheet's month is read from its own title."""
    name, path, rels = sheets(z)[0]
    out = set()
    for text, link in cells(z, path, rels, strings).values():
        m = link and re.search(r"/spreadsheets/d/([\w-]+)", link)
        if m and text.strip()[:3].lower() in NAMES:
            out.add(m[1])
    return out


def this_month(z, strings):
    """'YYYY-MM' from the front page's title, "Last Week on Destiny - December 2026"."""
    name, path, rels = sheets(z)[0]
    for text, _ in cells(z, path, rels, strings).values():
        m = re.search(r"Last Week on Destiny\s*-\s*([A-Za-z]+)\s+(20\d\d)", text)
        if m and m[1][:3].lower() in NAMES:
            return f"{m[2]}-{NAMES.index(m[1][:3].lower()) + 1:02d}"
    return None


def chapters(z, strings, refs=None, in_order=False):
    """{video id: [[seconds, label]]} from every weekly tab; `refs` gets {video: {seconds: (tab, row)}}.
    in_order: rows with the same time stay in sheet order (else sorted by label too)."""
    out = {}
    for name, path, rels in sheets(z)[1:]:
        grid = cells(z, path, rels, strings)
        rows = {}
        for ref, (text, link) in grid.items():
            col, row = split(ref)
            rows.setdefault(row, {})[col] = (text.strip(), link)
        # Columns as headed in row 1: Subject, Topic, Link to VOD, ?t=
        head = {text.lower(): col for col, (text, _) in rows.get(1, {}).items()}
        cs, ct, cl = head.get("subject"), head.get("topic"), head.get("link to vod")
        if not (cs and ct and cl):
            continue
        for r, row in rows.items():
            text, link = row.get(cl, ("", None))
            src = link or text
            m = VIDEO.search(src or "")
            t = re.search(r"[?&]t=(\d+)", src or "")
            subject, topic = row.get(cs, ("", None))[0], row.get(ct, ("", None))[0]
            if m and t and (subject or topic):
                out.setdefault(m[1], []).append([int(t[1]), f"{subject}: {topic}" if subject and topic else subject or topic])
                if refs is not None:
                    refs.setdefault(m[1], {}).setdefault(int(t[1]), (name, r))
    # Rows not filled in yet sit at ?t=0 (the week's template below the rows written so far, some
    # with a topic typed): only a video's first row at 0 is the stream's start.
    out = {k: [c for i, c in enumerate(v) if c[0] or not i] for k, v in out.items()}
    return {k: sorted(v, key=(lambda c: c[0]) if in_order else None) for k, v in out.items()}


_gids = {}  # sheet id -> {tab: gid}, for live_rows (a new week's tab: read again once)


def live_rows(video, month):
    """[[seconds, label, "sheet/gid/row"]] the sheet has for `video` right now: one fresh download of
    `month`'s spreadsheet ('YYYY-MM', else the newest month known). For a stream still going on:
    the editors write the rows as he streams, linking his YouTube live stream with ?t=, and change
    them until the week is done, so this is a draft each time it's read. Seconds are on the YouTube
    stream's clock."""
    months = load_json(MONTHS, {})
    sid = months.get(month) or (months[max(months)] if months else START)
    z = workbook(sid, cache=False)
    refs = {}
    found = tidy(chapters(z, shared(z), refs, in_order=True).get(video, []))  # template rows left out there
    tabs = {tab for tab, _ in refs.get(video, {}).values()}
    if tabs - set(_gids.get(sid, {})):
        try:
            _gids[sid] = tab_gids(sid, cache=False)
        except OSError:
            pass
    gids, where = _gids.get(sid, {}), refs.get(video, {})
    out = []
    for t, label in found:
        tab, row = where.get(t, (None, None))
        out.append([t, label, f"{sid}/{gids[tab]}/{row}"] if tab in gids else [t, label])
    return out


def main(refresh_all=False):
    months = load_json(MONTHS, {})  # {"YYYY-MM": sheet id}
    lwod = load_json(OUT, {})
    rows = load_json(ROWS, {})
    known = {v: k for k, v in months.items()}
    recent = set(sorted(months)[-2:]) if months else set()
    # Read the newest two months (or START) fresh; follow every link to a sheet not seen before.
    todo = [months[m] for m in sorted(months if refresh_all else recent)] or [START]
    done = set()
    while todo:
        sid = todo.pop(0)
        if sid in done:
            continue
        done.add(sid)
        month = known.get(sid)
        if month and month < FIRST_MONTH:
            continue
        fresh = refresh_all or month is None or month in recent
        z = workbook(sid, cache=not fresh)
        strings = shared(z)
        month = this_month(z, strings) or month
        if not month:
            continue
        months[month] = sid; known[sid] = month
        todo += [x for x in linked_sheets(z, strings) if x not in done and x not in known]
        if month < FIRST_MONTH:
            continue
        refs = {}
        found = chapters(z, strings, refs)
        lwod.update(found)
        try:
            rows.update(row_refs(refs, sid, tab_gids(sid, cache=not fresh)))
        except OSError as e:  # the links are a nicety: chapters still go out without them
            print(f"{month}: no tab ids ({e})", flush=True)
        print(f"{month}: {len(found)} videos, {sum(len(v) for v in found.values())} chapters", flush=True)
    OUT.write_text(json.dumps(lwod, separators=(",", ":"), ensure_ascii=False), encoding="utf8")
    MONTHS.write_text(json.dumps(dict(sorted(months.items())), indent=1), encoding="utf8")
    ROWS.write_text(json.dumps(dict(sorted(rows.items())), separators=(",", ":")), encoding="utf8")
    return lwod


if __name__ == "__main__":
    main("--all" in sys.argv)
