"""Fetch a video's English auto-captions for chat timing (sync_check.py).

    python -I scripts/captions.py <video id> [...]

Saves $CAPTIONS_DIR/<id>.en.json as {"title", "vtt", "info"} (info: id, title,
duration, description). yt-dlp does the asking, 15 s apart; a 429 or YouTube's
bot check stops the whole run (Blocked), as AGENTS.md asks.
"""
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(__file__))
from sync_check import CAPTIONS

YTDLP = os.environ.get("YTDLP", "yt-dlp")
PACE = 15
_last = 0.0


class Blocked(Exception):
    pass


def fetch(video, langs="en,en-orig"):
    """True when saved, False when the video has no English captions. langs: a single track asks YouTube less."""
    global _last
    wait = _last + PACE - time.time()
    if wait > 0:
        time.sleep(wait)
    _last = time.time()
    CAPTIONS.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        out = subprocess.run([YTDLP, "--skip-download", "--write-auto-subs", "--write-subs", "--sub-langs", langs,
                              "--sub-format", "vtt", "--write-info-json", "--no-warnings", "-o", f"{tmp}/%(id)s.%(ext)s",
                              f"https://www.youtube.com/watch?v={video}"], capture_output=True, text=True, timeout=300)
        err = out.stderr or ""
        if "HTTP Error 429" in err or "confirm you" in err or "not a bot" in err:
            raise Blocked(err.strip()[-200:])
        info_path = Path(tmp) / f"{video}.info.json"
        vtts = sorted(Path(tmp).glob(f"{video}.en*.vtt"), key=lambda p: p.name != f"{video}.en.vtt")
        if not info_path.exists():
            raise RuntimeError(err.strip()[-200:] or "no info")
        info = json.loads(info_path.read_text(encoding="utf8"))
        keep = {k: info.get(k) for k in ("id", "title", "duration", "description", "release_timestamp", "timestamp")}
        if not vtts:
            (CAPTIONS / f"{video}.en.missing.json").write_text(json.dumps({"title": info.get("title"), "info": keep}), encoding="utf8")
            return False
        (CAPTIONS / f"{video}.en.json").write_text(json.dumps(
            {"title": info.get("title"), "vtt": vtts[0].read_text(encoding="utf8"), "info": keep}), encoding="utf8")
        return True


if __name__ == "__main__":
    for v in sys.argv[1:]:
        print(v, fetch(v), flush=True)
