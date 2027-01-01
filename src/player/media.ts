// The phone's lock screen and notification, and the keyboard's media keys (the Media Session API):
// the playing chapter as the title, the stream as the artist, its picture; play and pause, 10 s back
// and forward, previous and next chapter (as the deck's chapter keys), and scrubbing to a time.
// It works fully for Kick recordings, which play in this page. A YouTube tape plays inside YouTube's
// own frame, and the browser may show that frame's session instead of this one.
import { youActed } from "./room";
import { cleanTitle } from "../lib/time";
import { state, vod } from "./state";

const ms = typeof navigator !== "undefined" && "mediaSession" in navigator ? navigator.mediaSession : null;

export interface MediaKeys { toggle: (play: boolean) => void; skip: (s: number) => void; chapter: (dir: number) => void; seek: (s: number) => void }

export function initMedia(keys: MediaKeys): void {
  if (!ms) return;
  const set = (a: MediaSessionAction, fn: MediaSessionActionHandler) => { try { ms.setActionHandler(a, (d) => { youActed(); fn(d); }); } catch { /* not offered here */ } };
  set("play", () => keys.toggle(true));
  set("pause", () => keys.toggle(false));
  set("seekbackward", (d) => keys.skip(-(d.seekOffset || 10)));
  set("seekforward", (d) => keys.skip(d.seekOffset || 10));
  set("previoustrack", () => keys.chapter(-1));
  set("nexttrack", () => keys.chapter(1));
  set("seekto", (d) => { if (d.seekTime !== undefined) keys.seek(d.seekTime); });
}

let shownFor = "", lastSecond = -1;

/** Called from tick() with the playing time: the details when the chapter changes, the position each second. */
export function mediaTick(t: number): void {
  if (!ms || !state.vod) return;
  const v = vod(), chs = v.chapters;
  let i = -1;
  chs.forEach(([c], j) => { if (c <= t) i = j; });
  const key = `${v.id}|${i}`;
  if (key !== shownFor) {
    shownFor = key;
    const name = cleanTitle(v.title);
    const pic = v.kick || v.clock ? null : `https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/hqdefault.jpg`;
    try {
      ms.metadata = new MediaMetadata({
        title: i >= 0 ? chs[i]![1] : name,
        artist: i >= 0 ? name : (v.date || ""),
        album: `DGG DVR${v.date ? ` · ${v.date}` : ""}`,
        artwork: pic ? [{ src: pic, sizes: "480x360", type: "image/jpeg" }] : [],
      });
    } catch { /* an old browser */ }
  }
  const p = state.ready ? state.player! : null;
  const ps = p ? p.getPlayerState() : -1;
  ms.playbackState = ps === 1 ? "playing" : ps === 2 ? "paused" : "none";
  const sec = Math.floor(t);
  if (sec === lastSecond || !p) return;
  lastSecond = sec;
  const duration = v.duration || p.getDuration() || 0;
  if (duration > 0 && t >= 0 && t <= duration) {
    try { ms.setPositionState({ duration, position: t, playbackRate: p.getPlaybackRate() || 1 }); } catch { /* a live tape's length moves */ }
  }
}
