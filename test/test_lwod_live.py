"""Which block of the LWOD sheet a live stream's chapters come from (scripts/lwod_sheet.py), no network:
python -I -m unittest discover -s test -p "test_*.py"
"""
import os
import sys
import unittest
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import lwod_sheet as ls  # noqa: E402

LIVE, UPLOAD, TEMPLATE = "aaaaaaaaaaa", "bbbbbbbbbbb", "https://youtu.be/MsZmSIQKGH4"
START = int(datetime(2026, 12, 24, 18, 55, tzinfo=timezone.utc).timestamp())  # 13:55 in Miami
DAY = 46380  # 24 Dec 2026 as the sheet counts days


def block(row, link, day=None, title=None, start=None, rows=(), empty=3):
    """{row: {column: (text, link)}} as the editors lay a stream out; rows: [(seconds, subject, topic)]."""
    tbd = link.startswith("TBD")
    base = link if link.startswith("http") else f"https://youtu.be/{link}"
    out = {row: {"G": (base, TEMPLATE if tbd else base), "H": ("?t=", None)},
           row + 1: {"B": (f"{day or 46357}.0", None), "C": (title or link, None),
                     "G": (f"Start time: {start or '1x:xxh'}{'' if not start else 'h'} Miami Steve", None)}}
    r = row + 2
    for t, subject, topic in rows:
        out[r] = {"C": (str(t / 86400), None), "E": (subject, None), "F": (topic, None), "G": (f"{base}?t={t}", None)}
        r += 1
    for i in range(empty):  # the template's rows: no time, so ?t=0
        out[r + i] = {"D": ("0", None), "E": ("Chatting", None), "G": (f"{base}?t=0", None)}
    out[r + empty] = {"E": ("Chatting", None), "F": ("END", None), "G": (f"{base}?t=0", None)}
    return out


HEAD = {1: {"B": ("Date", None), "C": ("Timestamp", None), "E": ("Subject", None), "F": ("Topic", None), "G": ("Link to VOD", None)}}
ROWS = [(0, "AFK", "Intro"), (176, "Chatting", "Merry Christmas"), (900, "Watching", "a video")]


class LiveBlock(unittest.TestCase):
    def setUp(self):
        self.saved = ls.sheets, ls.cells
        ls.sheets = lambda z: [("Landing Page", "", ""), ("2212-28122026", "", "")]

    def tearDown(self):
        ls.sheets, ls.cells = self.saved

    def found(self, *blocks):
        rows = {**HEAD, **{r: c for b in blocks for r, c in b.items()}}
        ls.cells = lambda *a: {f"{c}{r}": v for r, cols in rows.items() for c, v in cols.items()}
        return ls.blocks(None, [])

    def pick(self, blocks, live=True, at=3600):
        b = ls.live_block(self.found(*blocks), LIVE, START, live, START + at)
        return b and b["row"]

    def test_a_block_as_read(self):
        b, unused = self.found(block(2, LIVE, DAY, "chillin'", "13:55", ROWS), block(20, "TBD4"))
        self.assertEqual((b["video"], b["date"], b["minute"], b["next"]), (LIVE, DAY, 13 * 60 + 55, 7))
        self.assertEqual(b["rows"], [[0, "AFK: Intro", 4], [176, "Chatting: Merry Christmas", 5], [900, "Watching: a video", 6]])
        self.assertEqual((unused["video"], unused["date"], unused["minute"], unused["set"]), (None, None, None, False))

    def test_the_live_link_wins(self):
        self.assertEqual(self.pick([block(2, "TBD2", DAY, "x", "13:55", ROWS), block(20, LIVE, DAY, "x", "9:00")]), 20)

    def test_a_kick_link(self):
        rec, other = "01a2b99f-6200-7c57-9219-82ca8ce2d3aa", "01a21e2e-df30-7e6e-89d9-53b9689fcb4c"
        at = "https://kick.com/destiny/videos/"
        found = self.found(block(2, UPLOAD, DAY - 1, "a", "13:55", ROWS), block(20, at + rec, None, "b", None, ROWS), block(40, "TBD4"))
        self.assertEqual([(b["row"], b["kick"], len(b["rows"])) for b in found], [(2, None, 3), (20, rec, 3), (40, None, 1)])
        self.assertEqual(ls.live_block(found, LIVE, START, True, START + 3600, rec)["row"], 20)
        # Only the channel, or no recording known: by its date and start time.
        self.assertEqual(self.pick([block(2, at + other, DAY, "a", "9:00", ROWS), block(20, "https://kick.com/destiny", DAY, "b", "13:55", ROWS)]), 20)

    def test_a_placeholder_is_found_by_its_start_time(self):
        earlier = block(2, "TBD2", DAY, "a", "9:10", ROWS)
        self.assertEqual(self.pick([earlier, block(20, "TBD3", DAY, "b", "14:05", ROWS), block(40, "TBD4")]), 20)

    def test_or_by_the_date_when_only_one_has_it(self):
        self.assertEqual(self.pick([block(2, "TBD2", DAY - 1, "a", "13:50", ROWS), block(20, "TBD3", DAY, "b", None, ROWS)]), 20)
        self.assertIsNone(self.pick([block(2, "TBD2", DAY, "a", "1:00", ROWS), block(20, "TBD3", DAY, "b", "5:00", ROWS)]))

    def test_or_being_filled_in_before_its_head_is(self):
        unused = block(2, "TBD3"), block(20, "TBD4", rows=ROWS), block(40, "TBD5")
        self.assertEqual(self.pick(unused), 20)
        self.assertIsNone(self.pick(unused, at=100))  # rows later than the stream has run aren't its own

    def test_nothing_of_this_stream(self):
        self.assertIsNone(self.pick([block(2, UPLOAD, DAY - 1, "x", "13:55", ROWS), block(20, "TBD4")]))

    def test_the_reupload_s_link_counts_after_the_stream_only(self):
        blocks = [block(2, UPLOAD, DAY, "x", "13:55", ROWS)]
        self.assertIsNone(self.pick(blocks))  # live: an earlier stream started the same minute
        self.assertEqual(self.pick(blocks, live=False), 2)

    def test_miami_in_winter_and_summer(self):
        at = lambda *a: int(datetime(*a, tzinfo=timezone.utc).timestamp())
        self.assertEqual(ls.miami(START), (DAY, 13 * 60 + 55))
        self.assertEqual(ls.miami(at(2027, 1, 1, 3)), (46387, 22 * 60))  # still 31 Dec there
        self.assertEqual(ls.miami(at(2027, 3, 14, 6, 59))[1], 60 + 59)
        self.assertEqual(ls.miami(at(2027, 3, 14, 7))[1], 3 * 60)
        self.assertEqual(ls.miami(at(2027, 11, 7, 5, 59))[1], 60 + 59)
        self.assertEqual(ls.miami(at(2027, 11, 7, 6))[1], 60)


if __name__ == "__main__":
    unittest.main()
