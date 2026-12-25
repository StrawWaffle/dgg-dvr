"""scripts/live_captions.py with a made-up Kick recording, no network:
python -I -m unittest discover -s test -p "test_*.py"
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import live_captions as lc  # noqa: E402

SRC = "https://stream.kick.com/x/ivs/v1/1/ch/2026/12/19/7/0/recABC/media/hls/master.m3u8"
TRACK = "https://stream.kick.com/x/ivs/v1/1/ch/2026/12/19/7/0/recABC/media/hls/subtitles/en/playlist.m3u8"
MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subtitles",NAME="English",URI="subtitles/en/playlist.m3u8",LANGUAGE="en"\n'


def vtt(*cues):
    out = ["WEBVTT", ""]
    for t, text in cues:
        out += [f"00:00:{t:06.3f} --> 00:00:{t + 0.3:06.3f}", text, ""]
    return "\n".join(out)


# Kick's captions roll: each piece starts by repeating the cue the last one ended on.
PIECES = {
    0: vtt((0, "a b"), (1, "a b c")),
    1: vtt((12.5, "a b c"), (13, "a b c d"), (14, "d e f")),
    2: vtt((25, "d e f"), (26, "d e f g")),
    3: vtt((37.5, "d e f g"), (38, "h i")),
}


class Fake:
    def __init__(self, listed=4):
        self.listed, self.asked = listed, []

    def __call__(self, url, edge=False):
        self.asked.append(url.rsplit("/", 1)[1])
        if url == SRC:
            return MASTER
        if url == TRACK:
            return "#EXTM3U\n#EXT-X-PLAYLIST-TYPE:EVENT\n" + "".join(f"#EXTINF:12.500,\n{n}.vtt\n" for n in range(self.listed)) + "#EXT-X-ENDLIST\n"
        n = int(url.rsplit("/", 1)[1].split(".")[0])
        if n not in PIECES:
            raise lc.NotYet(403)
        return PIECES[n]


class LiveCaptions(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = {k: getattr(lc, k) for k in ("CACHE", "get", "GAP_S", "PIECE_S", "EDGE_S", "GONE_S", "LIST_S")}
        lc.CACHE = Path(self.tmp.name)
        lc.get = self.fake = Fake()
        lc.GAP_S = lc.PIECE_S = 0
        lc.EDGE_S = 999  # a live edge with nothing new isn't asked again within the test
        self.info = {"channel": "destiny", "src": SRC, "start": 1_000_000, "title": "Stream", "source": "destiny"}
        lc.Kick.live = lambda kick: [self.info]
        lc.Kick.rank = lambda kick: {}

    def tearDown(self):
        for k, v in self.saved.items():
            setattr(lc, k, v)
        del lc.Kick.live, lc.Kick.rank
        self.tmp.cleanup()

    def run_steps(self, w, n):
        for _ in range(n):
            w.step()

    def test_live_edge_first_then_from_the_start_without_overlaps(self):
        w = lc.Worker()
        w.refresh()
        s = w.streams["kick-recABC"]
        self.assertEqual(s.edge, 2)  # the last two listed pieces first
        self.run_steps(w, 5)
        got = [(l["piece"], l["text"]) for l in w.out]
        # Piece 2 was read before piece 1, so it came with the overlap; once piece 1 is in, it's sent again without.
        self.assertEqual(got, [(2, "d e f g"), (3, "h i"), (0, "a b c"), (1, "d e f"), (2, "g")])
        self.assertEqual(w.out[0]["t"], 25)
        self.assertEqual([l["w"] for l in w.out], [[0, 0, 0, 10], [0, 0], [0, 0, 10], [0, 10, 10], [0]])  # each word's own time
        self.assertEqual(self.fake.asked[:4], ["master.m3u8", "playlist.m3u8", "2.vtt", "3.vtt"])

    def test_a_restart_carries_on_and_sends_what_it_has_again(self):
        w = lc.Worker()
        w.refresh()
        self.run_steps(w, 5)
        again = lc.Worker()
        again.refresh()
        self.assertEqual({l["piece"] for l in again.out}, {0, 1, 2, 3})
        self.assertEqual(again.streams["kick-recABC"].low, 0)

    def test_a_stream_the_watcher_dropped_ends_and_its_pieces_go_once_sent(self):
        w = lc.Worker()
        w.refresh()
        self.run_steps(w, 3)  # 2, 3, then 4 isn't there
        lc.Kick.live = lambda kick: []
        w.refresh()
        s = w.streams["kick-recABC"]
        s.listed = s.last_new = 0  # long gone from the list, nothing new for long
        s.due = 0
        w.step()
        self.assertNotIn("kick-recABC", w.streams)
        sent = []

        class Reply:
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return b"{}"

        def urlopen(req, timeout=0):
            sent.append((req.get_header("Authorization"), json.loads(req.data)))
            return Reply()

        real, lc.urllib.request.urlopen = lc.urllib.request.urlopen, urlopen
        try:
            self.assertTrue(w.flush())
        finally:
            lc.urllib.request.urlopen = real
        auth, body = sent[0]
        self.assertEqual(auth, f"Bearer {lc.TOKEN}")
        self.assertEqual([(m["id"], m["live"]) for m in body["streams"]], [("kick-recABC", False)])
        self.assertEqual([l["piece"] for l in body["lines"]], [2, 3])
        self.assertFalse((lc.CACHE / "kick-recABC").exists())
        self.assertIsNone(w.flush())  # nothing left

    def test_no_english_captions_is_skipped_for_a_while(self):
        lc.get = lambda url, edge=False: "#EXTM3U\n"
        w = lc.Worker()
        w.refresh()
        self.assertEqual(w.streams, {})
        self.assertIn(SRC, w.skip)


if __name__ == "__main__":
    unittest.main()
