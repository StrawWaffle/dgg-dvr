"""Kick caption readers on other machines (scripts/kick_captions.py --part k/n), so the backfill
reads from more than one address.

    python -I scripts/kick_remote.py setup HOST k/n   copy the reader there and start it (again)
    python -I scripts/kick_remote.py pull HOST        bring its finished transcripts here
    python -I scripts/kick_remote.py status HOST      its log's last lines

HOST is an SSH name or user@host; KICK_SSH names the ssh program (default: Windows' own OpenSSH,
which has the keys). The remote side is ~/dgg-kick: the three scripts, empty stand-ins for the
transcripts and no-caption markers this checkout already has (todo() only checks they exist) and
an empty tapes.json of its own. No blocked-word list goes there (it would identify the owner), so
its transcripts come back unblanked. A cron line restarts the reader every 30 minutes if it isn't
running, as scripts/kick_backfill.ps1 does here; it reads at KICK_SUBS_PACE 1.

pull copies the remote's kick-*.txt this checkout lacks (non-empty and untouched for a minute, so
never half written), blanking the hook's words here as transcripts.save() does; then adds those
tapes' entries from its tapes.json to ours (by key, re-read just before an atomic replace, since
this checkout's own reader writes the file too; an entry lost anyway comes back on the next pull,
as the remote keeps them all) and copies its .none markers. The "DGG DVR Kick captions check"
commits them as usual.
scripts/kick_backfill.ps1 runs it every hour for each host it names.
"""
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import time

sys.path.insert(0, os.path.dirname(__file__))
from common import ROOT
import transcripts

SSH = os.environ.get("KICK_SSH") or (r"C:\Windows\System32\OpenSSH\ssh.exe" if os.name == "nt" else "ssh")
OUT = ROOT / "data" / "transcripts"
NONE = ROOT / "data" / "cache" / "kick-subs"
SCRIPTS = ["common.py", "transcripts.py", "kick_captions.py"]
ALIVE = "test -f kick.pid && kill -0 $(cat kick.pid) 2>/dev/null"  # a pid file: pgrep -f would match this shell
RUN = ("cd ~/dgg-kick && { " + ALIVE + "; } || { KICK_SUBS_PACE=1 nohup python3 -I "
       "scripts/kick_captions.py --from-site --watch --budget 100000000 --part {part} >> kick.log 2>&1 & echo $! > kick.pid; }")


def ssh(host, cmd, data=None):
    r = subprocess.run([SSH, "-o", "BatchMode=yes", host, cmd], input=data, capture_output=True, timeout=600)
    if r.returncode:
        raise SystemExit(f"{host}: {r.stderr.decode('utf8', 'replace').strip()[:300]}")
    return r.stdout


def add(tar, name, data=b"", mode=0o644):
    info = tarfile.TarInfo(name)
    info.size, info.mode = len(data), mode
    tar.addfile(info, io.BytesIO(data))


def setup(host, part):
    k, n = (int(x) for x in part.split("/"))
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tar:
        for s in SCRIPTS:
            add(tar, f"scripts/{s}", (ROOT / "scripts" / s).read_bytes())
        for f in OUT.glob("kick-*.txt"):
            add(tar, f"data/transcripts/{f.name}")
        for f in NONE.glob("*.none"):
            add(tar, f"data/cache/kick-subs/{f.name}", b"done here")
    run = RUN.replace("{part}", f"{k}/{n}")
    # the remote's tapes.json holds only its own entries; kept if it's there already
    cmd = ("mkdir -p ~/dgg-kick && cd ~/dgg-kick && tar -x && rm -rf hooks &&"
           "(test -s data/transcripts/tapes.json || echo {} > data/transcripts/tapes.json) && "
           "{ test -f kick.pid && kill $(cat kick.pid) 2>/dev/null; sleep 1; true; } && "
           "(crontab -l 2>/dev/null | grep -v dgg-kick; echo '*/30 * * * * " + run + "') | crontab - && "
           + run + "; sleep 3; " + ALIVE + " && echo started")
    print(ssh(host, cmd, buf.getvalue()).decode().strip() or "not started: see ~/dgg-kick/kick.log")


def pull(host):
    listing = ("cd ~/dgg-kick && { find data/transcripts -name 'kick-*.txt' -size +0 -mmin +1; "
               "find data/cache/kick-subs -name '*.none'; "
               "echo data/transcripts/tapes.json; } > .pull && tar -c -T .pull")
    raw = ssh(host, listing)
    got, nones, theirs = 0, 0, {}
    bad = transcripts.blocked()
    with tarfile.open(fileobj=io.BytesIO(raw)) as tar:
        for m in tar.getmembers():
            name = os.path.basename(m.name)
            data = tar.extractfile(m).read()
            if name == "tapes.json":
                theirs = json.loads(data.decode("utf8") or "{}")
            elif name.endswith(".none"):
                if not (NONE / name).exists():
                    (NONE / name).write_bytes(data)
                    nones += 1
            elif re.fullmatch(r"kick-[\w-]+\.txt", name) and not (OUT / name).exists():
                text = data.decode("utf8").splitlines()
                if bad:
                    text = [bad.sub("[ __ ]", l) for l in text]
                tmp = OUT / (name + ".tmp")
                tmp.write_text("\n".join(text) + "\n", encoding="utf8", newline="\n")
                os.replace(tmp, OUT / name)
                got += 1
    # entries only for transcripts that are here; ours re-read last and replaced in one step
    ours = json.loads((OUT / "tapes.json").read_text(encoding="utf8"))
    new = {k: v for k, v in theirs.items() if k not in ours and (OUT / f"{k}.txt").exists()}
    if new:
        ours.update(new)
        tmp = OUT / "tapes.json.tmp"
        tmp.write_text(json.dumps(ours, indent=1, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf8", newline="\n")
        os.replace(tmp, OUT / "tapes.json")
    print(f"{time.strftime('%Y-%m-%d %H:%M')} {host}: {got} transcripts, {len(new)} tapes, {nones} no-caption markers")


def main():
    if len(sys.argv) < 3 or sys.argv[1] not in ("setup", "pull", "status"):
        raise SystemExit(__doc__)
    what, host = sys.argv[1], sys.argv[2]
    if what == "setup":
        setup(host, sys.argv[3])
    elif what == "pull":
        pull(host)
    else:
        print(ssh(host, "cd ~/dgg-kick && tail -n 8 kick.log; " + ALIVE + " && echo running || echo NOT running").decode())


if __name__ == "__main__":
    main()
