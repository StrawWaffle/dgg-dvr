"""YouTube's preview sprite sheets ("storyboards") for each upload: data/storyboards-backfill.json
(this script, run by hand for older uploads) and data/storyboards.json (the updater, for new ones).
Two files so the updater's commits and a backfill's never touch the same file.

    python -I scripts/storyboards.py [--max N]

The player shows a frame above the activity strip while hovering it. For Kick recordings it
reads Kick's own sprite sheets; for YouTube uploads it needs the storyboard spec from the
watch page (ytInitialPlayerResponse.storyboards.playerStoryboardSpecRenderer.spec), which
the browser can't fetch from another site. So it's collected here: {video id: spec}; the build
turns both files into data/boards/<n>.json (scripts/site-data.mjs).

The spec holds a signature per level (`rs$...`, sent as &sigh=). A spec read on 2 Dec 2026
still loaded on 7 Dec, so signatures last at least days; the player hides the picture if a
sheet fails to load.

Only uploads without a spec are fetched, newest first, one watch page every 15 s (AGENTS.md),
and only as far as the spec (about 0.9 MB of the page's 1.8 MB). A 429/503 or a bot check
stops the run. --max N stops after N pages. The updater makes no extra requests: it keeps the
spec from the watch page it already reads for each new upload (remember()).
"""
import json
import re
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, __import__("os").path.dirname(__file__))
from common import CACHE, ROOT, load_json

OUT = ROOT / "data" / "storyboards.json"  # the updater's
BACKFILL = ROOT / "data" / "storyboards-backfill.json"  # this script's
SITE_VODS = ROOT / "site" / "data" / "vods.json"
PACE = 15
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
SPEC = re.compile(r'"playerStoryboardSpecRenderer":\{"spec":"((?:[^"\\]|\\.)*)"')


class Blocked(Exception):
    pass


def spec_of(page):
    """The storyboard spec in a watch page (text), or None."""
    m = SPEC.search(page)
    return json.loads(f'"{m[1]}"') if m else None


def remember(vid, page):
    """Keep the spec from a watch page read for something else (update.py's new uploads)."""
    spec = spec_of(page)
    if spec:
        have = load_json(OUT, {})
        have[vid] = spec
        save(have, OUT)
    return spec


def save(have, path=BACKFILL):
    path.write_text(json.dumps(dict(sorted(have.items())), separators=(",", ":")), encoding="utf8")


def fetch_spec(vid):
    """Read the watch page only until the spec has gone by."""
    req = urllib.request.Request(f"https://www.youtube.com/watch?v={vid}", headers={"User-Agent": UA, "Accept-Language": "en"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            buf = b""
            while chunk := r.read(65536):
                buf += chunk
                at = buf.find(b"playerStoryboardSpecRenderer")
                if at >= 0 and buf.find(b'"', buf.find(b'"spec":"', at) + 8) > 0:
                    break
                if len(buf) > 4_000_000:
                    break
    except urllib.error.HTTPError as e:
        if e.code in (403, 429, 503):
            raise Blocked(f"HTTP {e.code}")
        raise
    text = buf.decode("utf8", "replace")
    if "not a bot" in text or "/sorry/" in text[:5000]:
        raise Blocked("bot check")
    return spec_of(text)


def from_cache(vods, have):
    """Specs from watch pages already in the request cache (match.py and update.py read them)."""
    import hashlib
    n = 0
    for v in vods:
        if v["id"] in have:
            continue
        p = CACHE / hashlib.sha1(f"https://www.youtube.com/watch?v={v['id']}".encode()).hexdigest()[:20]
        if p.exists():
            spec = spec_of(p.read_bytes().decode("utf8", "replace"))
            if spec:
                have[v["id"]] = spec
                n += 1
    return n


def main():
    limit = int(sys.argv[sys.argv.index("--max") + 1]) if "--max" in sys.argv else None
    vods = sorted(load_json(SITE_VODS, []), key=lambda v: v["date"], reverse=True)
    have = load_json(BACKFILL, {})
    known = set(load_json(OUT, {}))
    cached = from_cache([v for v in vods if v["id"] not in known], have)
    if cached:
        save(have)
    todo = [v["id"] for v in vods if v["id"] not in have and v["id"] not in known]
    print(f"{len(have)} have a spec ({cached} from the cache), {len(todo)} to fetch", flush=True)
    done = none = 0
    for i, vid in enumerate(todo[:limit]):
        if i:
            time.sleep(PACE)
        try:
            spec = fetch_spec(vid)
        except Blocked as e:
            print(f"{vid}: {e}; stopping", flush=True)
            break
        except Exception as e:
            print(f"{vid}: {e!r}", flush=True)
            continue
        if not spec:
            none += 1
            continue
        have[vid] = spec
        save(have)
        done += 1
        if done % 25 == 0:
            print(f"{done} fetched", flush=True)
    print(f"fetched {done}, {none} without a spec; {len(have)} in all", flush=True)


if __name__ == "__main__":
    main()
