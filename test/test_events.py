"""python -I -m unittest discover -s test -p "test_*.py" """
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import events

USER = {"id": 1, "nick": "a", "features": ["flair1", "subscriber"], "createdDate": "2020-01-01T00:00:00Z", "watching": None}
CLIP = "https://r2cdn.destiny.gg/tts/clips/4259-0f1d38d7-13fe-4ff2-bcdf-61c2590d0796.mp3"


def ev(kind, **frame):
    return {"ts": "2026-12-31T22:27:51.657000Z", "type": kind, "frame": json.dumps({"nick": "a", "data": "hi ", **frame})}


class Events(unittest.TestCase):
    def test_rows(self):
        t, f = 1798756071, ["flair1", "subscriber"]
        self.assertEqual(events.row(ev("DONATION", user=USER, amount=500, audio=CLIP)), [t, "donation", "a", f, "hi", 500, CLIP[-45:-4].lstrip("/")])
        self.assertEqual(events.row(ev("DONATION", user=USER, amount=500, audio="https://elsewhere.example/x.mp3"))[-1], "")
        self.assertEqual(events.row(ev("DONATION", user={**USER, "id": 0, "features": []}, amount=500, audio=CLIP))[-1], 1)
        self.assertEqual(events.row(ev("GIFTSUB", user=USER, tier=2, giftee="b")), [t, "gift", "a", f, "hi", 2, "b"])
        self.assertEqual(events.row(ev("MASSGIFT", user=USER, tier=1, quantity=3))[1:], ["gifts", "a", f, "hi", 1, 3])
        self.assertEqual(events.row(ev("SUBSCRIPTION", user=USER, tier=2, streak=7))[1:], ["sub", "a", f, "hi", 2, 7])
        self.assertEqual(events.row(ev("UNMUTE", nick="System", data="b"))[1:], ["unmute", "System", [], "b"])
        self.assertEqual(events.row(ev("DEATH", **{**USER, "data": "yumped too hard"})), [t, "death", "a", f, "yumped too hard"])
        self.assertEqual(events.row(ev("BAN", nick="Bot", data="b"))[1:], ["ban", "Bot", [], "b"])

    def test_nothing_private(self):
        self.assertNotIn("2020-01-01", json.dumps(events.row(ev("DEATH", **{**USER, "data": "x"}))))

    def test_unpinned_and_repeated(self):
        pin = ev("PIN", **{**USER, "data": "read this"})
        self.assertEqual(len(events.rows([pin, {"ts": pin["ts"], "type": "PIN", "frame": "{}"}, pin])), 1)
