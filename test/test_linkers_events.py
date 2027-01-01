"""python -I -m unittest discover -s test -p "test_*.py" """
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import linkers_events as le

T = "2026-09-11T05:38:02Z"
N = 1789105082


class Linkers(unittest.TestCase):
    def test_rows(self):
        self.assertEqual(le.row(T, "DONATION", "Subscriber", "a donated 1,005.50! a said... one\r two ", None), [N, "donation", "a", [], "one two", 100550, ""])
        self.assertEqual(le.row(T, "SUBSCRIPTION", "Subscriber", "a has resubscribed! Active for 29 months.", 2), [N, "sub", "a", [], "", 2, 29])
        self.assertEqual(le.row(T, "SUBSCRIPTION", "Subscriber", "a is now a Tier II subscriber! a said... hi", 2), [N, "sub", "a", [], "hi", 2, 0])
        self.assertEqual(le.row(T, "GIFTSUB", "Subscriber", "a gifted b a Tier I subscription!", 1), [N, "gift", "a", [], "", 1, "b"])
        self.assertEqual(le.row(T, "MASSGIFT", "Subscriber", "a gifted 10 Tier I subscription(s) to the community!", 1), [N, "gifts", "a", [], "", 1, 10])
        self.assertEqual(le.row(T, "MUTE", "Bot", "x muted by Bot", None), [N, "mute", "Bot", [], "x"])

    def test_clip(self):
        clip = {"submitter": "A", "anonymous": True, "message": "[duke] L. L.", "submitted_at": "Sep 11, 2026 1:37:30 AM EDT", "played_at": "Sep 11, 2026 1:38:00 AM EDT",
                "audio_url": "https://r2cdn.destiny.gg/tts/clips/22-ab.mp3"}
        mine, other, late = [N, "donation", "a", [], "L. L.", 500, ""], [N, "donation", "b", [], "L. L.", 500, ""], [N + 9000, "donation", "a", [], "L. L.", 500, ""]
        le.add_clips([other, late, mine], [clip])
        self.assertEqual([mine[6], other[6], late[6]], ["22-ab", "", ""])
        self.assertEqual([mine[7:], other[7:]], [[1], []])

    def test_missing(self):
        ours = [[10, "mute", "Bot", ["bot"], "x"]]
        self.assertEqual(le.missing([[12, "mute", "Bot", [], "x"], [12, "mute", "Bot", [], "y"], [90, "mute", "Bot", [], "x"]], ours),
                         [[12, "mute", "Bot", [], "y"], [90, "mute", "Bot", [], "x"]])
