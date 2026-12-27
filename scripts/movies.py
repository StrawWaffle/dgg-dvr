"""site/data/movies.json: chat's movie nights, for the overview's DINKDONK channel.

    python -I scripts/movies.py

What was watched and when is dinkdonk.mov's watch log (by Mitch), read through Glorp's API, which
already asks for it every 6 hours (glorp/server/schedule.go), so DinkDonk gets no request more.
It has no lengths. Those, and a film's year (remakes share a name), are Wikidata's (CC0; IMDb's own
files may not be republished), found by IMDb id. A film Wikidata has no length for but chat rated:
its rating closes just after the film, so the time from its start to then.
data/movie-lengths.json keeps what was found, so a run asks only about films new to it, and
again after a month about those nobody knew.

Each entry, newest first, its empty end left out (src/lib/films.ts reads them):
  [unix start, title, 1 if TV, minutes, year, conductor, picker, how it was picked, rating id, notes, 1 if only the date is known]
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, get, load_json

API = "https://glorp-api.strawwaffle.dev"
WIKIDATA = "https://query.wikidata.org/sparql"
OUT = ROOT / "site" / "data" / "movies.json"
LENGTHS = ROOT / "data" / "movie-lengths.json"
RATINGS_PER_RUN = int(os.environ.get("MOVIE_RATINGS", "10"))
ASK_AGAIN = 30 * 86400
PER_QUERY = 400


def episodes(title):
    """How many episodes a log line stands for: "The Boondocks - S3E5-E7" is 3."""
    m = re.search(r"(?<![A-Za-z])E(\d{1,3})\s*[-–]\s*(?:S\d+)?E?(\d{1,3})\b", title, re.I)
    n = int(m[2]) - int(m[1]) + 1 if m else 1
    return n if 1 <= n <= 30 else 1


def date_only(at):
    """Midnight in New York to the second: the log had only the date."""
    d = datetime.fromtimestamp(at, timezone.utc)
    # Summer time: the second Sunday of March to the first of November (Python has no zone list on Windows or in a slim image).
    sunday = lambda month, n: (lambda f: f + timedelta(days=(6 - f.weekday()) % 7 + 7 * (n - 1)))(datetime(d.year, month, 1, tzinfo=timezone.utc))
    summer = sunday(3, 2) + timedelta(hours=7) <= d < sunday(11, 1) + timedelta(hours=6)
    return (d.hour, d.minute, d.second) == (4 if summer else 5, 0, 0)


def rating_minutes(at_ms, vote):
    """From a film's start to its rating's close, when that could be a film's length."""
    end = vote.get("ended") or vote.get("ends") or 0
    m = round((end - at_ms) / 60000)
    return m if 5 <= m <= 360 else 0


def wikidata(ids):
    """{imdb id: [minutes or 0, year or 0]} for the ids Wikidata has."""
    query = ("SELECT ?i (MAX(?d) AS ?s) (MIN(YEAR(?p)) AS ?y) WHERE { VALUES ?i {" + " ".join(f'"{i}"' for i in ids) + "} ?f wdt:P345 ?i. "
             "OPTIONAL { ?f p:P2047/psn:P2047/wikibase:quantityAmount ?d. } OPTIONAL { ?f wdt:P577 ?p. } } GROUP BY ?i")
    req = urllib.request.Request(WIKIDATA, data=urllib.parse.urlencode({"query": query}).encode(),
                                 headers={"User-Agent": "Mozilla/5.0 (compatible; python-urllib)", "Accept": "application/sparql-results+json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        found = json.loads(r.read())["results"]["bindings"]
    return {b["i"]["value"]: [round(float(b["s"]["value"]) / 60) if "s" in b else 0, int(b["y"]["value"]) if "y" in b else 0] for b in found}


def fill(movies, known, now, pause=1.5):
    """Asks for the lengths not known yet; returns how many ids and ratings it asked about."""
    def due(key):
        k = known.get(key)
        return k is None or (not k[0] and now - k[2] > ASK_AGAIN)
    ids = sorted({m["imdb"] for m in movies if re.fullmatch(r"tt\d+", m.get("imdb") or "") and due(m["imdb"])})
    for i in range(0, len(ids), PER_QUERY):
        part = ids[i:i + PER_QUERY]
        got = wikidata(part)
        for x in part:
            known[x] = [*got.get(x, [0, 0]), now]
        time.sleep(pause)
    asked = 0
    for m in movies:
        if asked >= RATINGS_PER_RUN:
            break
        # A day after the film: its rating has closed.
        if not m.get("rating") or known.get(m.get("imdb"), [0])[0] or not due("rate:" + m["rating"]) or now - m["at"] / 1000 < 86400:
            continue
        vote = json.loads(get(f"{API}/votes/rate/{m['rating']}", pace=pause, cache=False))
        known["rate:" + m["rating"]] = [rating_minutes(m["at"], vote), 0, now]
        asked += 1
    return len(ids), asked


def entry(m, known):
    at, title, tv = m["at"] // 1000, m["title"].strip(), m.get("type") == "tv"
    minutes, year = (known.get(m.get("imdb")) or [0, 0])[:2]
    if tv:
        minutes, year = minutes * episodes(title), 0  # the id is the series': one episode's length, its first year
    if not minutes and m.get("rating"):
        minutes = (known.get("rate:" + m["rating"]) or [0])[0]
    row = [at, title, int(tv), minutes, year, m.get("conductor") or "", m.get("picker") or "", m.get("how") or "",
           m.get("rating") or "", " ".join((m.get("notes") or "").split()), int(date_only(at))]
    while not row[-1]:
        row.pop()
    return row


def main():
    movies = json.loads(get(f"{API}/movies", cache=False))["movies"]
    if len(movies) < 100:  # the log holds thousands: something answered wrongly, keep what's there
        raise SystemExit(f"only {len(movies)} films; keeping the old list")
    known, now = load_json(LENGTHS, {}), int(time.time())
    try:
        ids, ratings = fill(movies, known, now)
        print(f"asked about {ids} films, {ratings} ratings")
    except Exception as e:  # the list goes out without the new lengths; the next run asks again
        print("lengths:", repr(e)[:200])
    LENGTHS.write_text(json.dumps(known, separators=(",", ":"), sort_keys=True).replace('],"', '],\n"'), encoding="utf8")
    rows = sorted((entry(m, known) for m in movies), key=lambda r: -r[0])
    OUT.write_text("[" + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "]\n", encoding="utf8")
    print(f"{len(rows)} films and episodes, {sum(1 for r in rows if len(r) > 3 and r[3])} with a length")


if __name__ == "__main__":
    main()
