"""Transcripts from Filmot for videos only !live times, newest first, for chat timing.

    python -I scripts/filmot_captions.py [--credits N] [VIDEO ...]

Filmot (filmot.com) keeps YouTube's captions, so nothing here asks YouTube. /getvideos
with columns=subtitles returns whole transcripts, 10 videos for 2 credits; the free key
has 100 credits a month. The key comes from FILMOT_API_KEY or
%USERPROFILE%/.secrets/dgg-dvr/filmot_api_key, and is never printed.

Each transcript is saved as data/captions/<id>.en.json like captions.py's, with
"words" (seconds, word) in place of "vtt": Filmot gives each line's start, so a line's
words are spread evenly up to the next line. build_index.py --all then times them.

Which videos: no Kick start, no chat timing, no caption file, and Filmot listed English
captions for them (data/cache/filmot-meta.json, from /getvideos?columns=autosubs).
Stops before the credits run below --credits' reserve (default 4) or when Filmot says no.
"""
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, load_json

API = "https://apiv1.filmot.com/api/v1"
CAPTIONS = ROOT / "data" / "captions"
META = ROOT / "data" / "cache" / "filmot-meta.json"
WORD = re.compile(r"[a-z']+")


def key():
    k = os.environ.get("FILMOT_API_KEY")
    if not k:
        p = Path(os.environ.get("USERPROFILE") or Path.home()) / ".secrets" / "dgg-dvr" / "filmot_api_key"
        k = p.read_text(encoding="utf8").strip() if p.exists() else None
    if not k:
        raise SystemExit("no Filmot key: set FILMOT_API_KEY or put it in ~/.secrets/dgg-dvr/filmot_api_key")
    return k


def call(endpoint, **params):
    req = urllib.request.Request(f"{API}/{endpoint}?{urllib.parse.urlencode(params)}",
                                 headers={"X-API-Key": key(), "User-Agent": "dgg-dvr"})
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read()), int(r.headers.get("X-API-Credits-Remaining") or 0)


def words(transcript, duration):
    """[(seconds, word)] from Filmot's [{"t": text, "s": start}] lines."""
    lines = sorted((float(x["s"]), x["t"]) for x in transcript if x.get("t"))
    out = []
    for i, (s, text) in enumerate(lines):
        end = lines[i + 1][0] if i + 1 < len(lines) else min(s + 5, duration or s + 5)
        ws = WORD.findall(re.sub(r"\[[^\]]*\]|>>", " ", text).lower())
        step = max(0.0, end - s) / max(1, len(ws))
        out += [(round(s + j * step, 2), w) for j, w in enumerate(ws)]
    return out


def save(v):
    track = next((t for t in v.get("subtitles") or [] if t.get("lang") == "en" and t.get("transcript")), None)
    if not track:
        return False
    CAPTIONS.mkdir(parents=True, exist_ok=True)
    w = words(track["transcript"], v.get("duration"))
    (CAPTIONS / f"{v['id']}.en.json").write_text(json.dumps({
        "title": v["title"], "words": w, "source": "filmot", "auto": bool(track.get("isauto")),
        "info": {"id": v["id"], "title": v["title"], "duration": v.get("duration")}}), encoding="utf8")
    return True


def todo(named):
    if named:
        return named
    vods = load_json(ROOT / "data" / "vods.json", [])
    timing = load_json(ROOT / "data" / "timing.json", {})
    meta = load_json(META, {})
    want = []
    for v in sorted(vods, key=lambda v: v["date"], reverse=True):
        vid = v["youtube"]
        m = meta.get(vid) or {}
        if v.get("kick") or vid in timing or (CAPTIONS / f"{vid}.en.json").exists():
            continue
        if "en" in (m.get("autosubs") or "").split() + (m.get("manualsubs") or "").split():
            want.append(vid)
    return want


def main():
    args = sys.argv[1:]
    reserve = 4
    if "--credits" in args:
        i = args.index("--credits")
        reserve = int(args[i + 1])
        del args[i:i + 2]
    want = todo(args)
    print(f"{len(want)} videos to fetch", flush=True)
    left = None
    for i in range(0, len(want), 10):
        if left is not None and left - 2 < reserve:
            print(f"stopping: {left} credits left (keeping {reserve})")
            break
        batch = want[i:i + 10]
        try:
            got, left = call("getvideos", id=",".join(batch), columns="subtitles", lang="en")
        except urllib.error.HTTPError as e:
            print(f"Filmot said {e.code}: {e.read().decode('utf8', 'replace')[:200]}")
            break
        saved = sum(save(v) for v in got)
        print(f"{i + len(batch)}/{len(want)}: saved {saved} of {len(batch)}; {left} credits left", flush=True)


if __name__ == "__main__":
    main()
