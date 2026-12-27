"""python -I -m unittest discover -s test -p "test_*.py" """
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import movies


class Movies(unittest.TestCase):
    def test_episodes(self):
        self.assertEqual(movies.episodes("The Boondocks - S3E5-E7"), 3)
        self.assertEqual(movies.episodes("Andor - S1E2"), 1)
        self.assertEqual(movies.episodes("The Office - S2E1-S2E4"), 4)
        self.assertEqual(movies.episodes("WALL-E"), 1)

    def test_date_only(self):
        self.assertTrue(movies.date_only(1735534800))   # 30 Dec 2024 05:00 UTC, midnight in winter
        self.assertTrue(movies.date_only(1719806400))   # 1 Jul 2024 04:00 UTC, midnight in summer
        self.assertFalse(movies.date_only(1798359693))

    def test_rating_minutes(self):
        self.assertEqual(movies.rating_minutes(1798359693000, {"ended": 1798366413000}), 112)
        self.assertEqual(movies.rating_minutes(1798359693000, {}), 0)
        self.assertEqual(movies.rating_minutes(0, {"ends": 1798366413000}), 0)

    def test_entry(self):
        known = {"tt1": [110, 1996, 0], "tt2": [25, 2005, 0], "tt3": [0, 0, 0], "rate:ab": [131, 0, 0]}
        self.assertEqual(movies.entry({"at": 1798359693000, "title": "Broken Arrow", "type": "movie", "imdb": "tt1", "conductor": "Ozma"}, known),
                         [1798359693, "Broken Arrow", 0, 110, 1996, "Ozma"])
        self.assertEqual(movies.entry({"at": 1798359693000, "title": "The Boondocks - S3E5-E7", "type": "tv", "imdb": "tt2"}, known),
                         [1798359693, "The Boondocks - S3E5-E7", 1, 75])
        self.assertEqual(movies.entry({"at": 1798359693000, "title": "Mouse", "type": "movie", "imdb": "tt3", "rating": "ab"}, known)[3], 131)
        self.assertEqual(movies.entry({"at": 1735534800000, "title": "Kraven", "type": "movie"}, known)[-1], 1)

    def test_fill_asks_once(self):
        asked = []
        old, movies.wikidata = movies.wikidata, lambda ids: asked.append(ids) or {"tt1": [90, 2001]}
        try:
            known = {}
            films = [{"at": 0, "title": "A", "imdb": "tt1"}, {"at": 0, "title": "B", "imdb": "tt2"}]
            movies.fill(films, known, 100, pause=0)
            movies.fill(films, known, 200, pause=0)
            self.assertEqual(asked, [["tt1", "tt2"]])
            movies.fill(films, known, 200 + movies.ASK_AGAIN, pause=0)
            self.assertEqual(asked[1:], [["tt2"]])
        finally:
            movies.wikidata = old


if __name__ == "__main__":
    unittest.main()
