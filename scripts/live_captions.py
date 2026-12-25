"""Live transcripts: Kick's own captions, read while the stream is on, for the owner's live page.

    python -I scripts/live_captions.py --dry CHANNEL [SECONDS]    follow one live Kick channel and print
                                                                  its lines (nothing is sent; default 90 s)

scripts/service.py runs worker() in a thread when LIVE_INGEST_TOKEN is set. It follows what the
watcher already follows (scripts/watch.py writes site/data/live-now.json once a minute): Destiny's
growing Kick recording while he's live, and the Kick channels chat has in its top embeds (plus the
community shows' channels). So it asks Kick nothing but caption pieces.

How: a growing Kick recording lists an English caption track (subtitles/en/playlist.m3u8, ~12.5 s
WebVTT pieces named 0.vtt, 1.vtt, ...). Kick marks the playlist finished (#EXT-X-ENDLIST) while it
still grows, and a piece not written yet answers 403, so the playlist is read once, to find the live
edge, and after that each next piece is asked for by number every few seconds. One request at a time,
PACE seconds apart and a stream's own GAP_S apart (AGENTS.md: 2 s), live edges first in priority order
(Destiny, then by chat's ranking); with nothing due at an edge, the stream's earlier pieces are read
from its start (BACKFILL), so a stream picked up late still gets its whole transcript.

Lines: one per piece, the words new in it (kick_captions.words: Kick's captions roll, each cue
repeating the last). A piece read before the one ahead of it is sent again once that one is in, so
its first words lose the overlap. Each word's own time goes along (`w`), for the tagging page. Sent in batches to the auth service on oracle-vps
(POST LIVE_INGEST_URL with Bearer LIVE_INGEST_TOKEN), which keeps them for the owner, and Destiny's for
the LWOD editors too; a heartbeat
every minute keeps it knowing the worker is up. Pieces wait in data/cache/live-subs/<stream>/ until
the stream ends, so a restart carries on (and sends what it has again; the server replaces by piece).

Built for more platforms later: PLATFORMS maps a name to a reader with the same methods as Kick.
"""
import json
import os
import shutil
import sys
import threading
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, UA
import kick_captions

URL = os.environ.get("LIVE_INGEST_URL", "https://strawwaffle.dev/dgg-dvr/auth/api/live/ingest").strip()
TOKEN = os.environ.get("LIVE_INGEST_TOKEN", "").strip()
PACE = float(os.environ.get("LIVE_CAPTIONS_PACE", "1"))       # seconds between any two requests to Kick
GAP_S = 2          # and between two for the same stream (AGENTS.md)
BACKFILL = os.environ.get("LIVE_CAPTIONS_BACKFILL", "1") == "1"
CACHE = ROOT / "data" / "cache" / "live-subs"
LIST_S = 30        # how often live-now.json and chat's ranking are looked at again
EDGE_S = 3         # a live edge with no new piece yet: asked again this soon
PIECE_S = 10       # caught up: the next piece is ~12.5 s away, so wait this long before asking
GONE_S = 180       # a stream off the watcher's list stops once no new piece has come for this long
SEND_S = 5         # lines go out at most this often
BEAT_S = 60        # and something goes out at least this often
BLOCK_S = 1800     # Kick refusing (429/503, or 403 on a playlist): everything waits this long

status = {"state": "off", "following": [], "pieces": 0, "sent": 0, "last_sent": None, "last_error": None, "blocked_until": None}


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), "live captions:", *a, flush=True)


class NotYet(Exception):
    """A piece that isn't written yet (Kick answers 403 or 404)."""


class Blocked(Exception):
    pass


_last = [0.0]


def get(url, edge=False):
    """Text from Kick, paced. At a live edge a 403/404 means not written yet (NotYet); elsewhere a
    403, and anywhere a 429/503, means Kick refuses (Blocked)."""
    wait = _last[0] + PACE - time.time()
    if wait > 0:
        time.sleep(wait)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.read().decode("utf8", "replace")
    except urllib.error.HTTPError as e:
        if e.code in (403, 404) and edge:
            raise NotYet(e.code)
        if e.code in (403, 429, 503):
            raise Blocked(f"{e.code} from {url.split('/media/')[0]}")
        raise
    finally:
        _last[0] = time.time()


class Kick:
    """Kick: live recordings from the watcher's live-now.json, captions from the recording's playlist."""
    name = "kick"

    def live(self):
        """[{channel, src, start, title, source}] live now, as the watcher last saw it."""
        import kick_live
        now = kick_live.live_now()
        out = []
        if now.get("live") and now.get("kick_src"):
            out.append({"channel": "destiny", "src": now["kick_src"], "start": now.get("kick_start") or now.get("start"),
                        "title": now.get("title") or "", "source": "destiny"})
        for e in now.get("embeds") or []:
            if e.get("channel") and e.get("src"):
                out.append({"channel": str(e["channel"]).lower(), "src": e["src"], "start": e.get("start"),
                            "title": e.get("title") or "", "source": "embed"})
        return out

    def rank(self):
        """channel -> place in chat's embeds now (1 = most watched)."""
        import live_addon
        return {e["id"].lower(): i + 1 for i, e in enumerate(live_addon.embeds()) if e["platform"] == "kick"}

    def recording(self, src):
        return kick_captions.rec_id(src)

    def track(self, src):
        """The English caption playlist's address, or None when the recording has none."""
        import re
        master = get(src)
        m = re.search(r'TYPE=SUBTITLES[^\n]*LANGUAGE="en"[^\n]*|TYPE=SUBTITLES[^\n]*NAME="English"[^\n]*', master)
        uri = re.search(r'URI="([^"]+)"', m[0])[1] if m else None
        return src.rsplit("/", 1)[0] + "/" + uri if uri else None

    def count(self, track):
        """How many pieces the playlist lists, checking they're named by number (0.vtt, 1.vtt, ...)."""
        names = [l.strip() for l in get(track).splitlines() if l.strip() and not l.startswith("#")]
        if names and names[-1] != f"{len(names) - 1}.vtt":
            raise ValueError(f"pieces aren't numbered ({names[-1]})")
        return len(names)

    def piece(self, track, n, edge=False):
        return get(track.rsplit("/", 1)[0] + f"/{n}.vtt", edge=edge)

    def lines(self, prev, vtt):
        """(t, text, offsets) of the words new in this piece, or None: offsets, one per word, are tenths of a
        second from t (Kick times each word to ~0.5 s). prev: the piece before it, if read."""
        cues = kick_captions.cues(vtt)
        if not cues:
            return None
        first = cues[0][0]
        words = [(t, w) for t, w in kick_captions.words([prev, vtt] if prev else [vtt]) if t >= first]
        if not words:
            return None
        t0 = words[0][0]
        return t0, " ".join(w for _, w in words), [max(0, round((t - t0) * 10)) for t, _ in words]


PLATFORMS = {"kick": Kick()}


class Stream:
    def __init__(self, platform, info, track, count):
        self.p = PLATFORMS[platform]
        self.platform, self.channel, self.source = platform, info["channel"], info["source"]
        self.title, self.start, self.src = info.get("title") or "", info.get("start"), info["src"]
        self.id = f"{platform}-{self.p.recording(info['src'])}"
        self.track = track
        self.rank = None
        self.dir = CACHE / self.id
        self.dir.mkdir(parents=True, exist_ok=True)
        self.have = {int(f.stem) for f in self.dir.glob("*.vtt") if f.stem.isdigit()}
        self.edge = max(0, count - 2)       # the next piece asked for at the live edge
        self.low = 0                        # backfill: the lowest piece not looked at yet
        self.due = 0.0
        self.caught = False                 # reached the live edge at least once
        self.touched = 0.0                  # its last request to Kick
        self.last_new = time.time()
        self.listed = time.time()           # last seen in the watcher's list
        self.noprev = set()                 # pieces whose line was made without the piece before
        self.sent_text = {}                 # piece -> text sent, so an emptied line is sent too

    def meta(self, live=True):
        return {"id": self.id, "platform": self.platform, "channel": self.channel, "title": self.title,
                "start": self.start, "source": self.source, "rank": self.rank, "live": live}

    def order(self):
        return (self.source != "destiny", self.rank or 99)

    def read(self, n):
        f = self.dir / f"{n}.vtt"
        return f.read_text(encoding="utf8") if f.exists() else None


class Worker:
    def __init__(self, send=True):
        self.send = send
        self.streams = {}          # id -> Stream
        self.skip = {}             # src -> time to look again (no captions, or failed)
        self.out, self.out_lock = [], threading.Lock()
        self.ended = []            # metas of streams that stopped, to send once
        self.listed_at = 0.0

    # ---------- what to follow ----------
    def refresh(self):
        now = time.time()
        self.listed_at = now
        for name, p in PLATFORMS.items():
            try:
                live = p.live()
            except Exception as e:
                status["last_error"] = f"live list: {e!r}"[:200]
                continue
            try:
                ranks = p.rank()
            except Exception:
                ranks = {}
            for info in live:
                sid = f"{name}-{p.recording(info['src'])}"
                s = self.streams.get(sid)
                if s:
                    s.listed, s.title = now, info.get("title") or s.title
                    s.rank = 0 if s.source == "destiny" else ranks.get(s.channel)
                    continue
                if self.skip.get(info["src"], 0) > now:
                    continue
                try:
                    track = p.track(info["src"])
                    if not track:
                        log(f"{info['channel']}: no English captions")
                        self.skip[info["src"]] = now + 3600
                        continue
                    s = Stream(name, info, track, p.count(track))
                except Blocked:
                    raise
                except Exception as e:
                    log(f"{info['channel']}: can't follow ({e!r})"[:200])
                    self.skip[info["src"]] = now + 600
                    continue
                s.rank = 0 if s.source == "destiny" else ranks.get(s.channel)
                self.streams[sid] = s
                log(f"following {s.channel} ({s.id}) from piece {s.edge}, {len(s.have)} pieces kept")
                for n in sorted(s.have):  # carried over from before a restart: send again
                    self.made(s, n)
        status["following"] = [{"id": s.id, "channel": s.channel, "edge": s.edge, "pieces": len(s.have)}
                               for s in self.ordered()]

    def ordered(self):
        return sorted(self.streams.values(), key=Stream.order)

    # ---------- reading ----------
    def step(self):
        """One request to Kick, the most useful one; False when nothing was due."""
        now = time.time()
        for s in self.ordered():
            if s.due <= now and now - s.touched >= GAP_S:
                s.touched = now
                self.edge(s)
                return True
        if BACKFILL:
            for s in self.ordered():
                while s.low < s.edge and s.low in s.have:
                    s.low += 1
                if s.low < s.edge and now - s.touched >= GAP_S:
                    s.touched = now
                    n = s.low
                    try:
                        self.store(s, n, s.p.piece(s.track, n))
                    except NotYet:
                        pass
                    s.low += 1
                    return True
        return False

    def edge(self, s):
        now = time.time()
        if s.edge in s.have:
            s.edge += 1
            return
        try:
            vtt = s.p.piece(s.track, s.edge, edge=True)
        except NotYet:
            s.caught = True
            s.due = time.time() + EDGE_S
            if now - s.listed > LIST_S * 2 and now - s.last_new > GONE_S:
                self.end(s)
            return
        self.store(s, s.edge, vtt)
        s.edge += 1
        s.last_new = now
        # Caught up: the next piece is about a piece's length away. Behind: carry on.
        s.due = time.time() + (PIECE_S if s.caught else GAP_S)

    def store(self, s, n, vtt):
        (s.dir / f"{n}.vtt").write_text(vtt, encoding="utf8")
        s.have.add(n)
        status["pieces"] += 1
        self.made(s, n)
        if n + 1 in s.noprev:  # the piece after was read first: its line again, without the overlap
            self.made(s, n + 1)

    def made(self, s, n):
        prev = s.read(n - 1) if n > 0 else None
        vtt = s.read(n)
        if vtt is None:
            return
        if prev is None and n > 0:
            s.noprev.add(n)
        else:
            s.noprev.discard(n)
        line = s.p.lines(prev, vtt)
        text = line[1] if line else ""
        if not text and n not in s.sent_text:
            return
        if s.sent_text.get(n) == text:
            return
        s.sent_text[n] = text
        t = line[0] if line else kick_captions.cues(vtt)[0][0] if kick_captions.cues(vtt) else 0
        item = {"stream": s.id, "piece": n, "t": round(t, 2), "text": text, "w": line[2] if line else []}
        if self.send:
            with self.out_lock:
                self.out.append(item)
        else:
            print(f"[{s.channel} {n} {int(t) // 3600}:{int(t) // 60 % 60:02d}:{int(t) % 60:02d}] {text}", flush=True)

    def end(self, s):
        log(f"{s.channel} ({s.id}) ended at piece {s.edge}")
        self.streams.pop(s.id, None)
        with self.out_lock:
            self.ended.append(s.meta(live=False))

    # ---------- sending ----------
    def flush(self, force=False):
        """Sends what's waiting: True when it went, None when there was nothing, False when it failed."""
        with self.out_lock:
            lines, ended = self.out[:1000], list(self.ended)
        if not (lines or ended or force):
            return None
        live = {s.id: s for s in self.streams.values()}
        metas = [s.meta() for s in live.values()] + ended
        needed = {l["stream"] for l in lines}
        if not needed <= {m["id"] for m in metas}:  # lines of a stream that ended before they went
            metas += [{"id": i, "platform": i.split("-", 1)[0], "channel": "unknown", "live": False} for i in needed - {m["id"] for m in metas}]
        body = json.dumps({"streams": metas, "lines": lines}).encode()
        req = urllib.request.Request(URL, data=body, method="POST", headers={
            "Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json", "User-Agent": "dgg-dvr live captions"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                r.read()
        except Exception as e:
            status["last_error"] = f"send: {e!r}"[:200]
            return False
        with self.out_lock:
            del self.out[:len(lines)]
            self.ended = self.ended[len(ended):]
        for m in ended:  # its lines are in: the pieces can go
            shutil.rmtree(CACHE / m["id"], ignore_errors=True)
        status["sent"] += len(lines)
        status["last_sent"] = time.time()
        return True

    def sender(self):
        last = 0.0
        while True:
            time.sleep(SEND_S)
            went = self.flush(force=time.time() - last > BEAT_S)
            if went:
                last = time.time()
            elif went is False:
                time.sleep(30)

    def run(self, until=None):
        while until is None or time.time() < until:
            try:
                if time.time() - self.listed_at > LIST_S:
                    self.refresh()
                if not self.step():
                    time.sleep(1)
                status["state"] = "following" if self.streams else "idle"
            except Blocked as e:
                status["state"], status["last_error"] = "blocked", str(e)
                status["blocked_until"] = time.time() + BLOCK_S
                log(f"Kick refused ({e}); waiting {BLOCK_S // 60} min")
                time.sleep(BLOCK_S)
            except Exception as e:  # one bad moment shouldn't stop it
                status["last_error"] = repr(e)[:200]
                log("error:", repr(e)[:200])
                time.sleep(30)


def worker():
    """service.py's thread: follows and sends for good."""
    if not TOKEN:
        return
    w = Worker()
    status["state"] = "starting"
    threading.Thread(target=w.sender, daemon=True).start()
    log(f"on; sending to {URL}")
    w.run()


def main():
    if len(sys.argv) >= 3 and sys.argv[1] == "--dry":
        import kick_vods
        channel = sys.argv[2].lower()
        seconds = float(sys.argv[3]) if len(sys.argv) > 3 else 90
        rec = kick_vods.live_recording(channel)
        if not rec:
            raise SystemExit(f"{channel} isn't live on Kick")
        info = {"channel": channel, "src": rec["src"], "start": rec["start"], "title": rec["title"], "source": "embed"}
        Kick.live = lambda self: [info]
        Kick.rank = lambda self: {}
        global CACHE, BACKFILL
        CACHE = CACHE.parent / "live-subs-dry"
        BACKFILL = False
        Worker(send=False).run(until=time.time() + seconds)
        shutil.rmtree(CACHE, ignore_errors=True)
        return
    raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
