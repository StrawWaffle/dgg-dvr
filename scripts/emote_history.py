"""Mirrors the archive's emote and flair history into site/data/emote-history/.

The owner's dgg-archive keeps every version of destiny.gg's emotes.css,
emotes.json, flairs.css and flairs.json, and every image they used, and
exports them at <ARCHIVE_URL>/assets/export/:

  index.json          which file was in force when ({from, until, after, source, file})
  emote-names.json    {NAME: [[from, until|null], ...]}: when each word was an emote
  files/<hash>.css    a version, its image links pointing at ../img/<key>
  files/<hash>.json   a version, its image links pointing at img/<key>
  img/<key>           every archived image (emotes/<hash>.png, ...)

Everything but the two index files is named by its content and never
changes, so only what's missing here is fetched. Images are found through
the files' own links (the export has no listing). The replay page picks the
versions in force at each moment (src/lib/emotes.ts, src/player/chat.ts).

  python -I scripts/emote_history.py
"""
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "data" / "emote-history"
BASE = os.environ.get("ARCHIVE_URL", "http://api:8000").rstrip("/") + "/assets/export/"
# Image links as the export writes them: ../img/<key> in CSS, img/<key> in JSON.
IMG = re.compile(r"""(?:\.\./)?img/([\w./-]+?\.(?:png|gif|webp|jpe?g|avif|svg))""", re.I)
SAFE = re.compile(r"^[\w./-]+$")


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=120) as r:
        return r.read()


def put(rel, data):
    target = (OUT / rel).resolve()
    if OUT.resolve() not in target.parents:
        raise ValueError(f"outside the mirror: {rel}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)


def main():
    index_raw = get("index.json")
    names_raw = get("emote-names.json")
    index = json.loads(index_raw)
    json.loads(names_raw)  # must read, or nothing is replaced

    files = sorted({v["file"] for versions in index["files"].values() for v in versions})
    fetched_files = fetched_images = 0
    images = set()
    for rel in files:
        if not SAFE.match(rel) or ".." in rel:
            raise ValueError(f"odd file name in the index: {rel}")
        local = OUT / rel
        if local.exists():
            data = local.read_bytes()
        else:
            data = get(rel)
            put(rel, data)
            fetched_files += 1
        images.update(IMG.findall(data.decode("utf8", "replace")))

    missing = set(index.get("images", {}).get("missing", []))
    failed = []
    for key in sorted(images - missing):
        if ".." in key:
            continue
        rel = "img/" + key
        if (OUT / rel).exists():
            continue
        try:
            put(rel, get(rel))
            fetched_images += 1
        except Exception as e:  # one lost image shouldn't stop the rest
            failed.append(f"{key} ({e})")

    # The index files last, so the page never points at a file not here yet.
    put("emote-names.json", names_raw)
    put("index.json", index_raw)
    print(f"emote history: {len(files)} versions ({fetched_files} new), {len(images)} images ({fetched_images} new)"
          + (f", {len(failed)} failed: {', '.join(failed[:5])}" if failed else ""))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print("emote history not updated:", repr(e)[:300])
        sys.exit(1)
