// A link that plays only a part of a tape (&clip=<in>-<out>, lib/links.ts): it opens at IN and
// stops at OUT, with chat as always. Everything is in the link; nothing is uploaded or kept. A bar
// under the video says so the whole time: how far the clip is, and the way to the whole stream.
// Going well outside the part, or playing on after it, makes it an ordinary tape again.
import { clipParam, type Span } from "../lib/links";
import { hmsRound } from "../lib/time";
import { $ } from "../ui/dom";
import { playing, state } from "./state";
import { shareUrl } from "./main";

let span: Span | null = null, inside = false, astray = 0;
/** The clip that just ended, while the bar offers it again. */
let ended: Span | null = null, endedAt = 0;

/** The part being played, for the strip (the rest dims) and the address. */
export const clipSpan = (): Span | null => span;
export function setClipSpan(s: Span | null): void {
  span = s; inside = false; astray = 0; ended = null;
  bar(0);
}

/** The link to a part of this tape. */
export function clipUrl(s: Span): string {
  const u = new URL(shareUrl(s.a));
  u.searchParams.delete("t");
  u.searchParams.set("clip", clipParam(s));
  return u.toString();
}

function bar(at: number) {
  const s = span ?? ended, el = $("clip-bar");
  el.hidden = !s;
  if (!s) return;
  const len = s.b - s.a, done = ended ? len : Math.min(len, Math.max(0, at));
  el.classList.toggle("ended", !!ended);
  $("clip-bar-what").textContent = ended ? "CLIP ENDED" : "YOU'RE WATCHING A CLIP";
  $("clip-bar-time").textContent = `${hmsRound(Math.floor(done))} / ${hmsRound(len)}`;
  $("clip-bar-done").style.width = `${(done / len) * 100}%`;
  $("clip-bar-again").hidden = !ended;
}

/** From tick(). */
export function clipTick(t: number): void {
  if (ended && Date.now() - endedAt > 1000 && playing()) setClipSpan(null); // played on
  if (!span || !state.ready) return;
  const { a, b } = span;
  if (t >= a - 1 && t < b) { inside = true; astray = 0; bar(t - a); return; }
  if (!playing()) return;
  if (inside && t >= b && t < b + 3) {
    state.player!.pauseVideo();
    ended = span; endedAt = Date.now(); span = null;
    bar(b - a);
    return;
  }
  // The player needs a moment to get to IN; after that, being elsewhere means the viewer went there.
  if (inside || ++astray > 20) setClipSpan(null);
}

export function initClipLink(): void {
  $("clip-bar-again").onclick = () => {
    const s = ended;
    if (!s || !state.ready) return;
    setClipSpan(s);
    state.player!.seekTo(s.a, true); state.player!.playVideo();
  };
  $("clip-bar-all").onclick = () => { setClipSpan(null); if (state.ready) state.player!.playVideo(); };
}
