"""python -I -m unittest discover -s test -p "test_*.py" """
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import polls


def poll(**k):
    return {"start_time": "2027-01-01T05:31:17.000Z", "duration": 15000, "question": "q?", "options": ["Yes", "No"],
            "votes": [68, 19], "weighted": 0, "started_by": "someone", "source": "frames", **k}


class Polls(unittest.TestCase):
    def test_row_has_no_names(self):
        self.assertEqual(polls.row(poll()), [1798781477, 15, "q?", ["Yes", "No"], [68, 19]])
        self.assertEqual(polls.row(poll(weighted=1))[-1], 1)

    def test_nobody_voted(self):
        self.assertIsNone(polls.row(poll(votes=[0, 0])))

    def test_only_our_own(self):
        got = polls.by_month([poll(), poll(start_time="2026-12-01T00:00:00.000Z"), poll(source="mitchdev", start_time="2020-01-01T00:00:00.000Z")])
        self.assertEqual(list(got), ["2026-12", "2027-01"])
