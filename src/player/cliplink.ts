// A link that plays only a part of a tape (&clip=<in>-<out>, lib/links.ts): it opens at IN and
// stops at OUT, with chat as always. Everything is in the link; nothing is uploaded or kept. Going
// well outside the part, or playing on after it, makes it an ordinary tape again.
import { clipParam, type Span } from "../lib/links";
import { hmsRound } from "../lib/time";
import { $ } from "../ui/dom";
import { playing, state } from "./state";
import { toast } from "./chapters";
import { osd } from "./deck";
import { shareUrl } from "./main";

let span: Span | null = null, inside = false, astray = 0, endedAt = 0;

/** The part being played, for the strip (the rest dims) and the address. */
export const clipSpan = (): Span | null => span;
export function setClipSpan(s: Span | null): void {
  span = s; inside = false; astray = endedAt = 0;
  if (s) osd(`CLIP · ${hmsRound(s.b - s.a)}`);
}

/** The link to a part of this tape. */
export function clipUrl(s: Span): string {
  const u = new URL(shareUrl(s.a));
  u.searchParams.delete("t");
  u.searchParams.set("clip", clipParam(s));
  return u.toString();
}

/** From tick(). */
export function clipTick(t: number): void {
  if (endedAt && Date.now() - endedAt > 1000 && playing()) { endedAt = 0; $("toast").hidden = true; } // played on
  if (!span || !state.ready) return;
  const { a, b } = span;
  if (t >= a - 1 && t < b) { inside = true; astray = 0; return; }
  if (!playing()) return;
  if (inside && t >= b && t < b + 3) {
    const s = span;
    state.player!.pauseVideo();
    span = null; endedAt = Date.now();
    toast("End of the clip. Play on to keep watching.", ["REPLAY", () => { setClipSpan(s); state.player!.seekTo(s.a, true); state.player!.playVideo(); }], 60000);
    return;
  }
  // The player needs a moment to get to IN; after that, being elsewhere means the viewer went there.
  if (inside || ++astray > 20) span = null;
}
