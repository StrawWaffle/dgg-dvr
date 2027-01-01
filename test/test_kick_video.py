"""python -I -m unittest discover -s test -p "test_*.py" """
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import kick_live as k

SRC = "https://stream.kick.com/a/ivs/v1/1/b/2026/12/30/21/44/sfHJ9EYavC15/media/hls/master.m3u8"
ID = "01a2cdc2-7920-7bba-9d4e-30e0e7404f60"


def page(url):
    return '<script type="application/ld+json">' + json.dumps({"@graph": [{"@type": "VideoObject", "contentUrl": url, "uploadDate": "2026-12-30T21:44:19Z", "name": "A stream"}]}) + "</script>"


class KickVideo(unittest.TestCase):
    def setUp(self):
        k.videos.clear(); k.looked.clear()

    def test_found_and_kept(self):
        asked = []
        get = lambda u: asked.append(u) or page(SRC)
        v = k.kick_video("somebody", ID, get)
        self.assertEqual((v["src"], v["start"], v["title"], v["channel"]), (SRC, 1798667059, "A stream", "somebody"))
        k.kick_video("somebody", ID, get)
        self.assertEqual(asked, [f"https://kick.com/somebody/videos/{ID}"])

    def test_only_kicks_own_video(self):
        self.assertIsNone(k.kick_video("x", ID, lambda u: page("https://evil.example/a.m3u8")))

    def test_live(self):
        asked = []
        rec = lambda c: asked.append(c) or {"id": ID, "start": 5, "title": "now", "src": SRC}
        v = k.kick_video("somebody", "live", recording=rec)
        self.assertEqual((v["src"], v["live"], v["exp"]), (SRC, True, None))
        k.kick_video("somebody", "live", recording=rec)
        self.assertEqual(asked, ["somebody"])
        self.assertIsNone(k.kick_video("other", "live", recording=lambda c: None))
        self.assertIsNone(k.kick_video("third", "live", recording=lambda c: {"start": 1, "title": "", "src": "https://evil.example/a.m3u8"}))
        self.assertTrue(k.VIDEO.match("/kick-video/some_one/live"))

    def test_limit(self):
        k.looked.extend([__import__("time").time()] * k.LOOKUPS_H)
        with self.assertRaises(k.Busy):
            k.kick_video("x", ID, lambda u: page(SRC))

    def test_address(self):
        self.assertTrue(k.VIDEO.match(f"/kick-video/some_one/{ID}"))
        for bad in ("/kick-video/a/../b", f"/kick-video/a b/{ID}", "/kick-video/a/123"):
            self.assertIsNone(k.VIDEO.match(bad))
