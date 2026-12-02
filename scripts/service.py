"""The DVR updater as a service: runs scripts/update.py on a schedule and on events.

    python -I scripts/service.py

- Every RUN_EVERY_HOURS (default 6): one update (new uploads, start times,
  chapters from the sheet, embeds). This is also the fallback for missed events.
- POST /event with dgg-archive's live-recorder webhook body: on "stream.offline"
  it checks every WATCH_EVERY_MIN (30) minutes for WATCH_HOURS (12), until a
  run adds the new upload. "stream.live" is noted only.
- POST /run: one update now.
- GET /health: when it last ran and how it went.

If EVENT_TOKEN is set, POSTs must carry it as "Authorization: Bearer <token>".
Listens on PORT (8080). Only one update runs at a time.
"""
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EVERY = float(os.environ.get("RUN_EVERY_HOURS", "6")) * 3600
WATCH_EVERY = float(os.environ.get("WATCH_EVERY_MIN", "30")) * 60
WATCH_FOR = float(os.environ.get("WATCH_HOURS", "12")) * 3600
TOKEN = os.environ.get("EVENT_TOKEN", "")

state = {"started": time.time(), "last_run": None, "last_result": None, "running": False,
         "watching_until": None, "last_event": None, "next_run": None}
wake = threading.Event()
lock = threading.Lock()


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def vod_count():
    try:
        return len(json.loads((ROOT / "data" / "vods.json").read_text(encoding="utf8")))
    except Exception:
        return 0


def run_update(why):
    with lock:
        state["running"] = True
        log("run:", why)
        before = vod_count()
        try:
            out = subprocess.run([sys.executable, "-I", str(ROOT / "scripts" / "update.py")], cwd=ROOT, timeout=3 * 3600)
            state["last_result"] = "ok" if out.returncode == 0 else f"exit {out.returncode}"
        except Exception as e:
            state["last_result"] = repr(e)[:200]
        state["last_run"] = time.time()
        state["running"] = False
        # A watch after a stream ended stops once a new upload has come in.
        if state["watching_until"] and vod_count() > before:
            log("new upload found: watch over")
            state["watching_until"] = None


def scheduler():
    next_full = time.time() + 60  # first run a minute after start
    while True:
        now = time.time()
        watching = state["watching_until"] and now < state["watching_until"]
        if state["watching_until"] and not watching:
            log("watch ended without a new upload")
            state["watching_until"] = None
        due = next_full if not watching else min(next_full, (state["last_run"] or 0) + WATCH_EVERY)
        state["next_run"] = due
        if now >= due:
            run_update("watching for an upload" if watching and due < next_full else "scheduled")
            if now >= next_full:
                next_full = time.time() + EVERY
            continue
        wake.wait(timeout=min(60, max(1, due - now)))
        if wake.is_set():
            wake.clear()
            if state.pop("run_now", False):
                run_update("asked")
                next_full = max(next_full, time.time() + 600)


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        log("http", self.address_string(), fmt % args)

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            return self.reply(200, {**state, "vods": vod_count()})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        if TOKEN and self.headers.get("Authorization", "") != f"Bearer {TOKEN}":
            return self.reply(401, {"error": "token"})
        path = self.path.split("?")[0]
        if path == "/run":
            state["run_now"] = True
            wake.set()
            return self.reply(202, {"ok": True})
        if path != "/event":
            return self.reply(404, {"error": "not found"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        except ValueError:
            return self.reply(400, {"error": "json"})
        kind = body.get("type")
        state["last_event"] = {"type": kind, "at": body.get("at"), "late": body.get("late"), "received": time.time()}
        log("event", kind, body.get("at"), "late" if body.get("late") else "")
        if kind == "stream.offline":
            state["watching_until"] = time.time() + WATCH_FOR
            wake.set()
        self.reply(202, {"ok": True})


def main():
    threading.Thread(target=scheduler, daemon=True).start()
    port = int(os.environ.get("PORT", "8080"))
    log(f"listening on :{port}; update every {EVERY / 3600:g} h; after a stream ends, every {WATCH_EVERY / 60:g} min for {WATCH_FOR / 3600:g} h")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
