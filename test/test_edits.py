"""python -I -m unittest discover -s test -p "test_*.py" """
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import edits


def speech(seed, secs):
    """Somebody talking, two words a second."""
    r = random.Random(seed)
    return [(i / 2, f"w{r.randrange(4000)}") for i in range(secs * 2)]


class Edits(unittest.TestCase):
    def setUp(self):
        self.streams = {"a": speech(1, 4000), "b": speech(2, 4000), "c": speech(3, 4000)}

    def video(self, *parts):
        """Words of a video made of [stream, from, seconds]; None: something else."""
        out, t, r = [], 0, random.Random(9)
        for s, at, secs in parts:
            ws = self.streams[s] if s else speech(99, 4000)
            # One word in ten is heard differently.
            out += [(t + x - at, w if r.random() > 0.1 else "other") for x, w in ws if at <= x < at + secs]
            t += secs
        return out, t

    def find(self, *parts):
        words, end = self.video(*parts)
        return [[a, b, s, round(o)] for a, b, s, o in edits.pieces(edits.hits(words, {k: edits.runs(w) for k, w in self.streams.items()}), end)]

    def test_cuts(self):
        got = self.find(["a", 3000, 30], ["a", 100, 200], ["a", 306, 100], ["b", 50, 300])
        self.assertEqual([g[2:] for g in got], [["a", 3000], ["a", 70], ["a", 76], ["b", -280]])
        for (a, b, *_), at in zip(got, (30, 230, 330, 630)):
            self.assertLessEqual(abs(b - at), 2)
        self.assertEqual(got[0][0], 0)

    def test_something_else_between(self):
        got = self.find(["a", 100, 200], [None, 0, 120], ["c", 100, 200])
        self.assertEqual([g[2] for g in got], ["a", "c"])
        self.assertGreater(got[1][0] - got[0][1], 90)
        self.assertEqual(self.find([None, 0, 600]), [])

    def test_moment(self):
        v = {"start": 1000, "fixes": [[1800, 4], [5400, 10], [9000, 10]], "joins": [[7000, 50]]}
        self.assertEqual([edits.moment(v, t) for t in (0, 5400, 7000)], [1004, 6410, 8060])
        self.assertEqual(edits.cuts([[0, 100, "s", 500], [100, 7000, "s", 1000]], {"s": {"start": 0}}), [[0, 100, 500], [100, 7000, 1100]])

    def test_lines_end_at_cuts(self):
        words = [(0, "a"), (1, "b"), (2, "c"), (3, "d"), (4, "e")]
        self.assertEqual(edits.transcripts.lines(words, [2, 4]), ["0\ta b", "2\tc d", "4\te"])
        self.assertEqual(edits.transcripts.lines(words), ["0\ta b c d e"])


if __name__ == "__main__":
    unittest.main()
