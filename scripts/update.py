"""One update of the index: new uploads, their start times, chapters, embeds; then publish.

    python -I scripts/update.py [--no-push]
    python -I scripts/update.py --kick destiny,somechannel   (quick: embeds and those Kick lists only)
    python -I scripts/update.py --live                       (quick: publish site/data/live-now.json)
    python -I scripts/update.py --transcripts                (quick: publish data/transcripts, the Whisper worker's)

data/transcripts is its own private repo since 9 Dec 2026 (strawwaffle/dgg-dvr-transcripts on Forgejo,
cloned there by docker/entrypoint.sh; git-ignored here): what was said is served only through the
auth service (auth/), so it stays out of this public repo. publish() commits it there.

1. New OmniBased uploads from the channel's feed (lengths from the watch page,
   15 s apart), added to data/vods.json.
2. Start times from the owner's dgg-archive (GET /streams): a session whose
   length matches the video to 3 s gives the exact start (from Kick's VOD list
   or destiny.gg's live feed). A session known only from chat's "Destiny is
   live" broadcast narrows the search for chat timing.
3. Captions for videos still without a start (a few per run), for chat timing.
4. Chapters from the LWOD sheet (scripts/lwod_sheet.py); go-live times from chat's
   !live replies (scripts/live_starts.py) for videos nothing else times.
5. Embeds from the archive (scripts/embeds.py), and Kick's recordings of them while Kick keeps them (scripts/kick_vods.py).
6. Chat's movie nights from DinkDonk's watch log (scripts/movies.py).
   Destiny.gg's polls from the archive, for the replay (scripts/polls.py),
   and deaths, donations, subs, pins, mutes and bans (scripts/events.py),
   and when each donation's TTS was read out (scripts/tts.py).
   Which moments of his streams the videos on his YouTube channel were cut from (scripts/edits.py), a few a run.
7. site/data/vods.json (scripts/build_index.py), then commit and push as
   StrawWaffle when anything changed (unless --no-push or DVR_PUSH=0).

Each step logs and carries on if it fails; the next run tries again.

The two quick modes are for scripts/watch.py, between full updates: --kick refreshes the
embeds and reads only the named channels' Kick lists, so a recording that just ended is
on the site within minutes; --live publishes the live state the watcher has written.
"""
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT, get, load_json, title_date
import archive
import captions
import transcripts
import kick_captions
import storyboards

CHANNEL = "UClt_id2lCH-wIFjiMWSMCWA"  # OmniBased
OTHER = re.compile(r"\s*\d{4}[- ]\d\d[- ]\d\d\s+(dariusirl|hasanabi|connorpoints|faetheewell|radiantsol)\b", re.I)
VODS = ROOT / "data" / "vods.json"
CAPTIONS_PER_RUN = int(os.environ.get("CAPTIONS_PER_RUN", "6"))
RECENT_FROM = "2026-01-01"  # YouTube captions and archive sessions only for these; older years use !live and Filmot
# Minutes of Kick caption reading per full update (every 6 h). 0 by default: the owner's PC reads them
# (scripts/kick_backfill.ps1, hourly in Task Scheduler), and two readers would fetch the same pieces.
# Keeping up takes more than it looks: Kick gets about 50-65 h of new video a day (Dec 2026), 7.5-10 h
# of reading at KICK_SUBS_PACE 2 s or 4-5 h at 1 s, so about 160 (2 s) or 80 (1 s) minutes a run. And
# this step holds the service's lock, so the quick checks (a stream's end, a new upload) wait for it:
# a long budget here delays them. A reader outside the lock is the better home for it.
# Since 7 Dec 2026 new recordings are the home server's Whisper worker's (scripts/whisper_kick.py,
# started by service.py when WHISPER_URL is set): leave this at 0 there.
KICK_CAPTIONS_MIN = float(os.environ.get("KICK_CAPTIONS_MIN", "0"))
RETRY_CAPTIONS = 2 * 3600  # seconds before asking again about a recent video with none
PUBLISHED = ["data/vods.json", "data/timing.json", "data/live.json", "data/live-sessions.json", "data/lwod.json", "data/lwod-months.json", "data/lwod-rows.json", "data/storyboards.json", "data/kick-parts.json",
             "site/data/vods.json", "site/data/embeds.json", "site/data/kick-vods.json", "site/data/emote-history",
             "site/data/live-now.json", "site/data/polls", "site/data/events", "site/data/tts", "site/data/edits.json", "data/edits.json", "site/data/movies.json", "data/movie-lengths.json"]
TRANSCRIPTS_REPO = transcripts.OUT  # data/transcripts, a repo of its own


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def git(*args, check=True, cwd=None):
    env = dict(os.environ, GIT_AUTHOR_NAME="StrawWaffle", GIT_COMMITTER_NAME="StrawWaffle",
               GIT_AUTHOR_EMAIL=os.environ.get("GIT_EMAIL", "355859478+StrawWaffle@users.noreply.github.com"))
    env["GIT_COMMITTER_EMAIL"] = env["GIT_AUTHOR_EMAIL"]
    helper = []
    if os.environ.get("GITHUB_TOKEN"):  # the token stays in the environment, never in .git/config
        helper = ["-c", "credential.helper=", "-c",
                  'credential.helper=!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f']
    return subprocess.run(["git", *helper, *args], cwd=cwd or ROOT, env=env, capture_output=True, text=True, check=check)


def new_uploads(vods):
    have = {v["youtube"] for v in vods}
    feed = ET.fromstring(get(f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL}", cache=False))
    ns = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015"}
    added = []
    for e in feed.findall("a:entry", ns):
        vid, title = e.find("yt:videoId", ns).text, e.find("a:title", ns).text
        date = title_date(title)
        if vid in have or not date:
            continue
        page = get(f"https://www.youtube.com/watch?v={vid}", pace=15, cache=False).decode("utf8", "replace")
        m = re.search(r'"lengthSeconds":"(\d+)"', page)
        if not m or int(m[1]) == 0:
            continue  # still processing (or live); next run
        step("storyboard", storyboards.remember, vid, page)  # the player's hover previews
        v = {"youtube": vid, "title": title, "date": date, "duration": int(m[1]), "kick": None, "ambiguous": False}
        vods.append(v)
        added.append(v)
        log("new upload", vid, date, title[:60])
    return added


def match_sessions(vods):
    """Start times from the archive's sessions, for videos that don't have one yet."""
    todo = [v for v in vods if not v.get("kick") and not OTHER.match(v["title"]) and v["date"] >= RECENT_FROM]
    if not todo:
        return 0
    day = lambda v: datetime.strptime(v["date"], "%Y-%m-%d").replace(tzinfo=timezone.utc)
    lo = int((min(day(v) for v in todo) - timedelta(days=2)).timestamp())
    sessions = archive.streams(lo, int(time.time()))
    found = 0
    for v in todo:
        d = day(v)
        near = []
        for s in sessions:
            a, e = archive.unix(s["start"]), archive.unix(s["end"])
            if not a or not e or not (d - timedelta(days=1)).timestamp() <= a <= (d + timedelta(days=2)).timestamp():
                continue
            near.append((abs((e - a) - v["duration"]), a, e, s))
        exact = [x for x in near if x[3].get("precision") == "exact" and x[0] <= 3]
        if len(exact) == 1:
            _, a, e, s = exact[0]
            v["kick"] = {"start": datetime.fromtimestamp(a, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                         "duration": e - a, "uuid": (s.get("kick_vod") or {}).get("id"), "from": "archive"}
            found += 1
            log("start from archive", v["youtube"], v["date"], v["kick"]["start"])
        elif not v.get("broadcast"):
            # Known only to the minute (chat's live broadcast): the window chat timing searches.
            close = sorted(x for x in near if x[0] <= 900)
            if len(close) == 1 or (len(close) > 1 and close[0][0] * 3 < close[1][0]):
                v["broadcast"] = close[0][1]
                log("broadcast start", v["youtube"], v["date"], close[0][1])
    return found


def no_captions(v):
    """True when YouTube had no captions for this video and it isn't worth asking again yet.
    A fresh upload has none for its first hours (automatic captions for a long stream take a
    while), so videos up to a week old are asked again once the last answer is 2 h old."""
    missing = captions.CAPTIONS / f"{v['youtube']}.en.missing.json"
    if not missing.exists():
        return False
    recent = datetime.strptime(v["date"], "%Y-%m-%d").replace(tzinfo=timezone.utc) > datetime.now(timezone.utc) - timedelta(days=7)
    return not recent or time.time() - missing.stat().st_mtime < RETRY_CAPTIONS


def fetch_captions(vods):
    timing = load_json(ROOT / "data" / "timing.json", {})
    # For timing a stream from chat, and for the transcript search: a recent upload without a transcript
    # wants its captions even once the archive has timed it.
    has_text = lambda vid: (transcripts.OUT / f"{vid}.txt").exists()
    want = [v["youtube"] for v in sorted(vods, key=lambda v: v["date"], reverse=True)
            if not v.get("kick") and not OTHER.match(v["title"]) and (v["youtube"] not in timing or not has_text(v["youtube"]))
            and v["date"] >= RECENT_FROM and not (captions.CAPTIONS / f"{v['youtube']}.en.json").exists() and not no_captions(v)]
    # YouTube videos chat embedded (embeds.py notes their ids), for the transcript search.
    for vid in load_json(ROOT / "data" / "youtube-embeds.json", {}):
        if not has_text(vid) and not (captions.CAPTIONS / f"{vid}.en.json").exists()                 and not (captions.CAPTIONS / f"{vid}.en.missing.json").exists():
            want.append(vid)
    for vid in want[:CAPTIONS_PER_RUN]:
        try:
            ok = captions.fetch(vid)
            log("captions", vid, "saved" if ok else "none")
        except captions.Blocked as e:
            log("YouTube refused (stopping captions for this run):", e)
            return
        except Exception as e:
            log("captions failed", vid, str(e)[:160])


def step(name, fn, *a):
    try:
        return fn(*a)
    except Exception as e:
        log(f"{name} failed:", repr(e)[:300])
        return None


def script(name, *args):
    out = subprocess.run([sys.executable, "-I", str(ROOT / "scripts" / name), *args], cwd=ROOT, capture_output=True, text=True)
    for line in (out.stdout + out.stderr).strip().splitlines()[-8:]:
        log(f"  {name}:", line)
    if out.returncode:
        log(f"{name} exited {out.returncode}")


def publish_transcripts(push, message):
    """Commits and pushes data/transcripts in its own repo (TRANSCRIPTS_REPO)."""
    if not (TRANSCRIPTS_REPO / ".git").exists():
        log("data/transcripts isn't its repo's clone; not publishing transcripts")
        return
    publish(push, ["."], message, repo=TRANSCRIPTS_REPO)


def publish(push, paths=PUBLISHED, message=None, repo=None):
    repo = repo or ROOT
    g = lambda *a, **k: git(*a, cwd=repo, **k)
    paths = [p for p in paths if (repo / p).exists()]
    changed = [l[3:] for l in g("status", "--porcelain", "--", *paths).stdout.splitlines() if l.strip()]
    if not changed:
        log("nothing changed")
        return
    log("changed:", " ".join(changed))
    if not push:
        log("not pushing (--no-push)")
        return
    # An --autostash pull whose stash doesn't apply cleanly leaves conflict markers in the file and
    # still exits 0; tapes.json went out like that on 7 Dec and stopped the Whisper worker.
    broken = []
    for c in changed:
        if c.endswith(".json"):
            try:
                json.loads((repo / c).read_text(encoding="utf8"))
            except (OSError, ValueError):
                broken.append(c)
    if broken:
        log("not publishing, not valid JSON (conflict markers?):", " ".join(broken))
        return
    g("add", "--", *paths)
    if not message:
        message = f"Data: update index ({len(load_json(ROOT / 'site' / 'data' / 'vods.json', []))} streams)"
    g("commit", "-q", "-m", message, "--", *paths)
    # --autostash: files another part wrote and hasn't published yet (a Whisper transcript between
    # its publishes) would otherwise stop the rebase, and every publish after it, with nothing pushed.
    r = g("pull", "-q", "--rebase", "--autostash", check=False)
    if r.returncode:
        log("pull failed:", r.stderr.strip()[-300:])
        g("rebase", "--abort", check=False)
        return
    r = g("push", "-q", check=False)
    log("pushed" if r.returncode == 0 else "push failed: " + r.stderr.strip()[-300:])


def main():
    push = "--no-push" not in sys.argv and os.environ.get("DVR_PUSH", "1") != "0"
    quick = "--kick" in sys.argv or "--live" in sys.argv or "--transcripts" in sys.argv
    log("quick update starts" if quick else "update starts")
    if push:
        r = git("pull", "-q", "--rebase", "--autostash", check=False)
        if r.returncode:
            log("pull failed:", r.stderr.strip()[-300:])
        if (TRANSCRIPTS_REPO / ".git").exists():
            r = git("pull", "-q", "--rebase", "--autostash", check=False, cwd=TRANSCRIPTS_REPO)
            if r.returncode:
                log("transcripts pull failed:", r.stderr.strip()[-300:])
    if "--live" in sys.argv:
        live = load_json(ROOT / "site" / "data" / "live-now.json", {})
        step("publish", publish, push, ["site/data/live-now.json"], "Data: live now" if live.get("live") else "Data: offline")
        return
    if "--transcripts" in sys.argv:
        step("publish", publish_transcripts, push, "Data: Whisper transcripts")
        log("quick update done")
        return
    if "--kick" in sys.argv:
        names = sys.argv[sys.argv.index("--kick") + 1]
        script("embeds.py")
        script("kick_vods.py", "--only", names)
        step("publish", publish, push, ["site/data/embeds.json", "site/data/kick-vods.json"], f"Data: Kick recordings ({names.replace(',', ', ')})")
        log("quick update done")
        return
    vods = load_json(VODS, [])
    step("new uploads", new_uploads, vods)
    if archive.available():
        step("sessions", match_sessions, vods)
    else:
        log("archive not reachable at", archive.ARCHIVE)
    vods.sort(key=lambda v: (v["date"], v["youtube"]))
    VODS.write_text(json.dumps(vods, indent=1), encoding="utf8")
    step("captions", fetch_captions, vods)
    script("lwod_sheet.py")
    script("live_starts.py")
    script("embeds.py")
    script("kick_vods.py")
    script("build_index.py")
    step("transcripts", lambda: log("transcripts written:", transcripts.write_missing()))
    script("emote_history.py")
    script("movies.py")
    script("polls.py")
    script("events.py")
    script("tts.py")
    script("edits.py")
    step("publish", publish, push)
    step("publish transcripts", publish_transcripts, push, "Data: transcripts")
    # Kick's own captions for its recordings (Destiny's, anythingelse's, the embedded channels'), read
    # slowly (kick_captions.py), after the rest is published so new uploads don't wait on them.
    if KICK_CAPTIONS_MIN > 0 and step("kick captions", kick_captions.run, KICK_CAPTIONS_MIN):
        step("publish", publish_transcripts, push, "Data: Kick captions")
    log("update done")


if __name__ == "__main__":
    main()
