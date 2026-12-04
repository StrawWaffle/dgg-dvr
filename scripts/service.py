"""The DVR updater as a service: runs scripts/update.py on a schedule and on events.

    python -I scripts/service.py

- Every RUN_EVERY_HOURS (default 6): one full update (new uploads, start times,
  chapters from the sheet, embeds, Kick recordings). The fallback for anything missed.
- Once a minute, scripts/watch.py's quick checks: Destiny live or offline (destiny.gg),
  chat's top embeds (the archive), and after a stream ends, Kick's recording and
  OmniBased's upload; they run update.py's quick modes or a full update when due.
- POST /event with dgg-archive's live-recorder webhook body: "stream.offline" starts
  the same watches as destiny.gg going offline (whichever comes first). "stream.live"
  is noted only.
- POST /run: one full update now.
- GET /health: when it last ran, how it went, and what the watcher is following.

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

sys.path.insert(0, os.path.dirname(__file__))
import watch

ROOT = Path(__file__).resolve().parent.parent
EVERY = float(os.environ.get("RUN_EVERY_HOURS", "6")) * 3600
TICK = float(os.environ.get("WATCH_TICK_S", "60"))
TOKEN = os.environ.get("EVENT_TOKEN", "")

state = {"started": time.time(), "last_run": None, "last_result": None, "running": False,
         "last_event": None, "next_run": None, "last_quick": None}
wake = threading.Event()
lock = threading.Lock()


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def vod_count():
    try:
        return len(json.loads((ROOT / "data" / "vods.json").read_text(encoding="utf8")))
    except Exception:
        return 0


def run_update(why, args=()):
    with lock:
        state["running"] = True
        log("run:", why)
        try:
            out = subprocess.run([sys.executable, "-I", str(ROOT / "scripts" / "update.py"), *args], cwd=ROOT, timeout=3 * 3600)
            result = "ok" if out.returncode == 0 else f"exit {out.returncode}"
        except Exception as e:
            result = repr(e)[:200]
        if args:
            state["last_quick"] = {"why": why, "at": time.time(), "result": result}
        else:
            state["last_run"], state["last_result"] = time.time(), result
        state["running"] = False


watcher = watch.Watcher(run=lambda args, why: run_update(why, args), full=run_update)


def watching():
    time.sleep(30)
    while True:
        watcher.tick()
        time.sleep(TICK)


def scheduler():
    next_full = time.time() + 60  # first run a minute after start
    while True:
        state["next_run"] = next_full
        if time.time() >= next_full:
            run_update("scheduled")
            next_full = time.time() + EVERY
            continue
        wake.wait(timeout=min(60, max(1, next_full - time.time())))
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
            return self.reply(200, {**state, "vods": vod_count(), "watch": watcher.status})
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
        if kind == "stream.offline" and not watcher.looking.get("destiny"):
            watcher.offline("webhook")
        self.reply(202, {"ok": True})


def main():
    threading.Thread(target=scheduler, daemon=True).start()
    threading.Thread(target=watching, daemon=True).start()
    port = int(os.environ.get("PORT", "8080"))
    log(f"listening on :{port}; full update every {EVERY / 3600:g} h; quick checks every {TICK:g} s")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
