"""One frame of a YouTube video at a given time, without downloading the video.

    python -I scripts/frames.py <video id> <seconds> [<seconds> ...] <out dir>

YouTube's video-only MP4 formats are fragmented, with an index (sidx) at the
start. We read the start of the file, find which fragment holds each time,
fetch just the header and that fragment (a few MB, `&range=` as YouTube's own
player asks), and let ffmpeg decode the frame. yt-dlp finds the format URL.
"""
import os
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request

YTDLP = os.environ.get("YTDLP", "yt-dlp")  # set YTDLP to use a particular copy
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36"


def format_url(video):
    # 1080p avc1 video only (itag 137), else the best mp4 video at most 1080p.
    out = subprocess.run([YTDLP, "-q", "--no-warnings", "-f", "137/bv*[height<=1080][ext=mp4]", "-g",
                          f"https://www.youtube.com/watch?v={video}"], capture_output=True, text=True, timeout=120)
    url = out.stdout.strip().splitlines()[0] if out.stdout.strip() else None
    if not url:
        raise RuntimeError(out.stderr.strip()[-300:])
    return url


def fetch(url, a, b):
    req = urllib.request.Request(f"{url}&range={a}-{b}", headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def boxes(data, start=0):
    i = start
    while i + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[i:i + 8])
        if size == 1:
            size = struct.unpack(">Q", data[i + 8:i + 16])[0]
        if size < 8:
            break
        yield kind.decode("latin-1"), i, size
        i += size


def index(head):
    """(init bytes end, [(start seconds, byte offset, byte size)]) from the file's sidx."""
    for kind, at, size in boxes(head):
        if kind == "sidx":
            p = at + 8
            version = head[p]
            scale = struct.unpack(">I", head[p + 8:p + 12])[0]
            if version == 0:
                first_off = struct.unpack(">I", head[p + 16:p + 20])[0]; q = p + 20
            else:
                first_off = struct.unpack(">Q", head[p + 20:p + 28])[0]; q = p + 28
            count = struct.unpack(">H", head[q + 2:q + 4])[0]; q += 4
            t, off, refs = 0, at + size + first_off, []
            for _ in range(count):
                ref, dur, _sap = struct.unpack(">III", head[q:q + 12]); q += 12
                n = ref & 0x7FFFFFFF
                refs.append((t / scale, off, n))
                t += dur; off += n
            return at, refs
    raise RuntimeError("no sidx in the first bytes")


def frames(video, times, out_dir):
    url = format_url(video)
    head = fetch(url, 0, 199_999)
    init_end, refs = index(head)
    os.makedirs(out_dir, exist_ok=True)
    got = []
    for t in times:
        seg = max((r for r in refs if r[0] <= t), key=lambda r: r[0])
        body = fetch(url, seg[1], seg[1] + seg[2] - 1)
        with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as f:
            f.write(head[:init_end] + body)
            tmp = f.name
        out = os.path.join(out_dir, f"{video}-{int(t)}.png")
        # The fragment starts at seg[0]; seek inside it to t.
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", f"{max(0, t - seg[0]):.2f}", "-i", tmp,
                        "-frames:v", "1", out], check=True, timeout=120)
        os.unlink(tmp)
        got.append((t, out))
        time.sleep(2)
    return got


if __name__ == "__main__":
    *ts, out = sys.argv[2:]
    for t, path in frames(sys.argv[1], [float(x) for x in ts], out):
        print(t, path)
