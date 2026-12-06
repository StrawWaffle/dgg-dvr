"""Kick recordings transcribed with Whisper on the home server, for the site's search.

    python -I scripts/whisper_kick.py --list                 what's left, and how long it would take
    python -I scripts/whisper_kick.py --test ID [MINUTES]    transcribe the first MINUTES (default 3) of a
                                                             recording and print it; nothing is saved
    python -I scripts/whisper_kick.py --once                 transcribe the next recording, then stop

scripts/service.py runs it as a background worker (worker()) when WHISPER_URL names the speaches
server (an OpenAI-style /v1/audio/transcriptions; on the home server, GTX 1070). It's outside the
update lock, so the quick checks never wait on it; finished transcripts are published by update.py
--transcripts under the lock.

What: every recording in site/data/kick-vods.json (Destiny's, anythingelse's, the embedded channels')
that ended at or after WHISPER_FROM (1796601600, 7 Dec 2026 00:00 UTC; earlier ones are the Kick
caption backfill's, scripts/kick_captions.py --ended-before), soonest deletion first. WHISPER_REDO=1
then also redoes older recordings Kick still keeps whose transcript came from Kick's captions.

How: Kick has no audio-only stream, so the lowest rendition (160p30, ~470 KB a piece) is read, one
piece a second (as the captions are; AGENTS.md), about 30 minutes of pieces at a time. The pieces are
MPEG-TS, so they're joined as they are and sent to speaches, which decodes them (no ffmpeg here). Times
come from the playlist's EXTINF (pieces are 10 or 12.5 s depending on the recording), plus Whisper's
word times. A chunk's words are kept in data/cache/whisper/<recording>/ so a restart carries on from
the next chunk; nothing of the video is kept. Language en, the silence filter (vad_filter) on, and a
hint: "Destiny stream with Destiny, " and the names in the wiki's Category:On-stream_personalities
(wiki.destiny.gg, cached a week), which keeps names right and the text punctuated. Segments Whisper
seems to have made up (repeating itself over music or silence) are dropped.

Out: data/transcripts/kick-<recording>.txt (transcripts.save, so the hook's words are blanked as
everywhere) and its tapes.json entry, with "via": "whisper". A recording Kick deletes within 48 h that
isn't done yet gets Kick's own captions instead (kick_captions.one), if it can.
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, UA, load_json
import kick_captions
import transcripts

URL = os.environ.get("WHISPER_URL", "").rstrip("/")
MODEL = os.environ.get("WHISPER_MODEL", "deepdml/faster-whisper-large-v3-turbo-ct2")
FROM = float(os.environ.get("WHISPER_FROM", "1796601600"))
REDO = os.environ.get("WHISPER_REDO", "") == "1"
PACE = float(os.environ.get("WHISPER_PACE", "1"))  # seconds between pieces from Kick
CHUNK = 30 * 60  # seconds of video sent at once
FALLBACK = 48 * 3600  # this close to Kick deleting it: Kick's captions instead
WIKI = "https://wiki.destiny.gg/api.php"
HINT_CHARS = 880  # Whisper reads about 224 tokens of hint; 71 names were 823 characters
KICK_LIST = ROOT / "site" / "data" / "kick-vods.json"
STATE = ROOT / "data" / "cache" / "whisper"
CAT = kick_captions.CAT

status = {"state": "idle", "recording": None, "chunk": None, "done": 0, "fallbacks": 0, "last_error": None, "since": None}
_last = [0.0]


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), "whisper:", *a, flush=True)


class Blocked(Exception):
    pass


def kick_get(url):
    """A GET to Kick's CDN, PACE seconds after the last one; Blocked on 403/429/503."""
    wait = _last[0] + PACE - time.time()
    if wait > 0:
        time.sleep(wait)
    _last[0] = time.time()
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code in (403, 429, 503):
            raise Blocked(f"{e.code} from {url.split('/media/')[0]}")
        raise


# ---------- the hint ----------
def hint():
    """'Destiny stream with Destiny, ' and the wiki's on-stream personalities, cut to fit."""
    path = STATE / "names.json"
    cached = load_json(path, {})
    names = cached.get("names") or []
    if not names or time.time() - cached.get("at", 0) > 7 * 86400:
        try:
            names, cont = [], {}
            while True:
                q = urllib.parse.urlencode({"action": "query", "list": "categorymembers", "cmtitle": "Category:On-stream_personalities",
                                            "cmlimit": 500, "format": "json", **cont})
                with urllib.request.urlopen(urllib.request.Request(f"{WIKI}?{q}", headers={"User-Agent": UA}), timeout=30) as r:
                    d = json.loads(r.read().decode("utf8"))
                names += [m["title"] for m in d["query"]["categorymembers"] if m.get("ns") == 0]
                if "continue" not in d:
                    break
                cont = d["continue"]
            names = sorted({re.sub(r"\s*\(.*?\)$", "", n).strip() for n in names} - {"Destiny"}, key=str.lower)
            STATE.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({"at": time.time(), "names": names}, ensure_ascii=False), encoding="utf8")
        except Exception as e:
            log("wiki names unavailable:", str(e)[:120])
    text = "Destiny stream with Destiny"
    for n in names:
        if len(text) + len(n) + 2 > HINT_CHARS - 1:
            break
        text += ", " + n
    return text + "."


# ---------- the recording ----------
def playlist(src):
    """[(start second, url)] of the lowest rendition's pieces, and the length."""
    base = src.rsplit("/", 1)[0] + "/"
    try:
        body = kick_get(base + "160p30/playlist.m3u8").decode("utf8")
        sub = base + "160p30/"
    except urllib.error.HTTPError:
        master = kick_get(src).decode("utf8")
        streams = re.findall(r"#EXT-X-STREAM-INF:([^\n]*)\n([^\n#]+)", master)
        bw = lambda attrs: int((re.search(r"BANDWIDTH=(\d+)", attrs) or [0, "0"])[1])
        uri = min(streams, key=lambda s: bw(s[0]))[1].strip()
        body = kick_get(base + uri).decode("utf8")
        sub = (base + uri).rsplit("/", 1)[0] + "/"
    out, t, dur = [], 0.0, None
    for line in body.splitlines():
        if line.startswith("#EXTINF:"):
            dur = float(line[8:].split(",")[0])
        elif line and not line.startswith("#") and dur is not None:
            out.append((t, line if line.startswith("http") else sub + line))
            t += dur
            dur = None
    return out, t


def transcribe(audio, offset):
    """Whisper's words for the joined pieces, at offset seconds into the recording: [(second, word)]."""
    boundary = uuid.uuid4().hex
    fields = {"model": MODEL, "language": "en", "response_format": "verbose_json", "vad_filter": "true",
              "temperature": "0", "prompt": hint()}
    parts = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    for g in ("word", "segment"):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="timestamp_granularities[]"\r\n\r\n{g}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="chunk.ts"\r\nContent-Type: video/mp2t\r\n\r\n'.encode())
    body = b"".join(parts) + audio + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(f"{URL}/v1/audio/transcriptions", data=body, method="POST",
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}", "User-Agent": UA})
    with urllib.request.urlopen(req, timeout=1800) as r:
        d = json.loads(r.read().decode("utf8"))
    words = []
    for s in d.get("segments") or []:
        # Made up: Whisper repeating itself (over music, silence) or sure it heard no speech.
        if s.get("compression_ratio", 0) > 2.4 or (s.get("no_speech_prob", 0) > 0.6 and s.get("avg_logprob", 0) < -1):
            continue
        for w in s.get("words") or []:
            raw = w.get("word", "")
            if not raw.strip():
                continue
            if words and not raw.startswith(" ") and raw[0] in "-'’":  # the rest of a word ("re" "-injected")
                words[-1] = (words[-1][0], words[-1][1] + raw.strip())
            else:
                words.append((round(offset + w["start"], 2), raw.strip()))
    return words


def one(rec, deadline=float("inf")):
    """Transcribes one recording, a chunk at a time; True once its transcript is written."""
    folder = STATE / rec["id"]
    folder.mkdir(parents=True, exist_ok=True)
    pieces, length = playlist(rec["src"])
    if not pieces:
        (STATE / f"{rec['id']}.none").write_text("no pieces", encoding="utf8")
        return False
    chunks = max(1, -(-int(length) // CHUNK))
    for k in range(chunks):
        done = folder / f"{k:03d}.json"
        if done.exists():
            continue
        if time.time() > deadline:
            return False
        a, e = k * CHUNK, (k + 1) * CHUNK
        mine = [(t, u) for t, u in pieces if a <= t < e]
        nxt = [(t, u) for t, u in pieces if t >= e][:1]  # one piece more, so a word across the cut is whole
        if not mine:
            done.write_text("[]", encoding="utf8")
            continue
        status.update(chunk=f"{k + 1}/{chunks}")
        audio = b"".join(kick_get(u) for _, u in mine + nxt)
        words = [w for w in transcribe(audio, mine[0][0]) if w[0] < e or k == chunks - 1]
        done.write_text(json.dumps(words, ensure_ascii=False), encoding="utf8")
    words = []
    for k in range(chunks):
        words += [tuple(w) for w in json.loads((folder / f"{k:03d}.json").read_text(encoding="utf8"))]
    tape = f"kick-{rec['id']}"
    if not transcripts.save(tape, words):
        (STATE / f"{rec['id']}.none").write_text("nothing said", encoding="utf8")
        ok = False
    else:
        transcripts.save_tape(tape, {"cat": CAT.get(rec["channel"], "ek"), "channel": rec["channel"], "title": rec["title"],
                                     "start": rec["start"], "end": rec["end"], "src": rec["src"], "exp": rec["exp"], "via": "whisper"})
        ok = True
    for f in folder.glob("*"):
        f.unlink()
    folder.rmdir()
    return ok


def todo():
    """Recordings to transcribe, soonest deletion first: the new ones, then (WHISPER_REDO) older
    ones whose transcript is Kick's captions."""
    now = time.time()
    tapes = transcripts.tapes()
    new, redo = [], []
    for r in load_json(KICK_LIST, []):
        channel, start, end, exp, src, title = r[0], r[1], r[2], r[3], r[4], r[5]
        rid = kick_captions.rec_id(src)
        if not rid or not end or end > now - 600 or (exp and exp < now + 3600):
            continue
        if (STATE / f"{rid}.none").exists():
            continue
        rec = {"channel": channel, "start": start, "end": end, "exp": exp, "src": src, "title": title, "id": rid}
        have = (transcripts.OUT / f"kick-{rid}.txt").exists()
        if end >= FROM and not have:
            new.append(rec)
        elif REDO and have and tapes.get(f"kick-{rid}", {}).get("via") != "whisper" and (exp or 0) - now > FALLBACK:
            redo.append(rec)
    key = lambda r: r["exp"] or float("inf")
    return sorted(new, key=key) + sorted(redo, key=key)


def next_one():
    """Does the next recording; True if a transcript was written, None if there was nothing to do."""
    recs = todo()
    if not recs:
        return None
    rec = recs[0]
    status.update(state="working", recording=f"{rec['channel']} {rec['id']}", chunk=None, since=time.time())
    if rec["exp"] and rec["exp"] - time.time() < FALLBACK and not (STATE / rec["id"]).exists():
        log(rec["channel"], rec["id"], "is deleted within 48 h: Kick's captions instead")
        status["fallbacks"] += 1
        return kick_captions.one(rec, time.time() + 6 * 3600)
    t0 = time.time()
    ok = one(rec)
    log(rec["channel"], rec["id"], ("written" if ok else "nothing said"), f"in {(time.time() - t0) / 60:.0f} min")
    return ok


def worker(published):
    """Runs for good (service.py's thread): a recording at a time; published() after each one written.
    service.py doesn't start it without the blocked-word list (transcripts.blocked), and save() refuses then too."""
    if transcripts.blocked() is None:
        log("no blocked-word list, not starting")
        status.update(state="off: no blocked-word list")
        return
    log(f"worker for {URL} ({MODEL}), recordings ended from {time.strftime('%Y-%m-%d %H:%M', time.gmtime(FROM))} UTC"
        + (", redoing caption transcripts" if REDO else ""))
    while True:
        try:
            got = next_one()
            if got:
                status["done"] += 1
                published()
            if got is None:
                status.update(state="idle", recording=None, chunk=None)
                time.sleep(15 * 60)
        except Blocked as e:
            status.update(state="refused by Kick", last_error=str(e))
            log("Kick refused:", e, "- waiting 30 min")
            time.sleep(30 * 60)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            status.update(state="waiting", last_error=str(e)[:200])
            log("unavailable:", str(e)[:200], "- waiting 10 min")
            time.sleep(10 * 60)
        except Exception as e:
            status.update(state="error", last_error=repr(e)[:200])
            log("failed:", repr(e)[:200], "- waiting 10 min")
            time.sleep(10 * 60)


def main():
    args = sys.argv[1:]
    if "--list" in args:
        recs = todo()
        hours = sum(r["end"] - r["start"] for r in recs) / 3600
        print(f"left: {len(recs)} recordings, {hours:.0f} h of video, ~{hours / 12.5 * PACE:.0f} h to fetch at {PACE:g} s a piece")
        for r in recs[:20]:
            print(f"  {r['channel']:<18} {r['id']}  {(r['end'] - r['start']) / 3600:4.1f} h  deleted {time.strftime('%d %b %H:%M', time.gmtime(r['exp'] or 0))}")
        return
    if not URL:
        raise SystemExit("WHISPER_URL isn't set")
    if "--test" in args:
        rid = args[args.index("--test") + 1]
        minutes = float(args[args.index("--test") + 2]) if len(args) > args.index("--test") + 2 else 3
        rec = next(({"src": r[4]} for r in load_json(KICK_LIST, []) if kick_captions.rec_id(r[4]) == rid), None)
        if not rec:
            raise SystemExit(f"{rid} isn't in {KICK_LIST}")
        pieces, _ = playlist(rec["src"])
        mine = [(t, u) for t, u in pieces if t < minutes * 60]
        t0 = time.time()
        words = transcribe(b"".join(kick_get(u) for _, u in mine), 0)
        print(f"{len(mine)} pieces, {len(words)} words, {time.time() - t0:.0f} s (fetching included)")
        for line in transcripts.lines(words)[:40]:
            print(line)
        return
    if "--once" in args:
        print(next_one())
        return
    raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
