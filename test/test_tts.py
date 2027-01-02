"""python -I -m unittest discover -s test -p "test_*.py" """
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import tts

URL = "https://r2cdn.destiny.gg/tts/clips/%s.mp3"


def ch(sec, status, clip=None, ms=10000, **more):
    item = clip and {"audioUrl": URL % clip, "durationMs": ms, "amount": 500, "message": "hi "}
    return {"at": f"2027-01-02T10:00:{sec:02}.500000Z", "status": status, "enabled": True, "item": item, **more}


T = tts.stamp("2027-01-02T10:00:00.500000Z")


class Tts(unittest.TestCase):
    def test_plays(self):
        got = lambda *c: [(round(p[0] - T, 1), round(p[1], 1), p[2]) for p in tts.plays(list(c))]
        self.assertEqual(got(ch(0, "playing", "1-a")), [(0, 10, "1-a")])  # its length
        self.assertEqual(got(ch(0, "playing", "1-a"), ch(4, "playing", "2-b", 3000)), [(0, 4, "1-a"), (4, 3, "2-b")])  # skipped
        self.assertEqual(got(ch(0, "playing", "1-a"), ch(4, "paused", "1-a"), ch(30, "playing", "1-a"), ch(50, "idle")), [(0, 4, "1-a"), (30, 6, "1-a")])
        self.assertEqual(got(ch(0, "playing", "1-a"), ch(20, "paused", "1-a"), ch(30, "playing", "1-a")), [(0, 10, "1-a"), (30, 10, "1-a")])  # again
        self.assertEqual(got(ch(0, "playing", "1-a", enabled=False), ch(1, "playing")), [])

    def test_old(self):
        c = lambda s, clip, ms: {"audio_url": URL % clip, "played_at": f"Sep 11, 2026 1:38:{s:02} AM EDT", "amount": "$1,005.00", "duration_ms": ms, "message": "m"}
        got = tts.old_plays([c(9, "2-b", 2000), c(0, "1-a", 20000)])
        self.assertEqual([(p[0], p[1], p[2], p[3]) for p in got], [(tts.stamp("2026-09-11T05:38:00Z"), 9, "1-a", 100500), (tts.stamp("2026-09-11T05:38:09Z"), 2, "2-b", 100500)])

    def test_names_are_chats(self):
        shown = {"1-a": [5, "donation", "Don", [], "words", 700, "1-a", 1]}
        self.assertEqual(tts.rows([[T, 3.04, "1-a", 500, "x"], [T + 9, 2, "2-b", 500, "y "]], shown),
                         [[round(T, 1), 3.0, "Don", 700, "words", 1, 1], [round(T + 9, 1), 2, "", 500, "y", 2]])

    def test_write_replaces_only_since(self):
        was = tts.OUT
        with tempfile.TemporaryDirectory() as d:
            tts.OUT = Path(d)
            try:
                tts.write([[T - 86400 * 40, 1, "", 0, "old"], [T - 50, 1, "", 0, "kept"], [T + 1, 1, "", 0, "gone"]], 0)
                tts.write([[T + 2, 1, "", 0, "new"]], T)
                self.assertEqual([r[4] for r in json.loads((Path(d) / "2027-01.json").read_text())], ["kept", "new"])
                self.assertEqual(json.loads((Path(d) / "months.json").read_text()), ["2026-11", "2027-01"])
            finally:
                tts.OUT = was


if __name__ == "__main__":
    unittest.main()
