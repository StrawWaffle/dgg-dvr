// A live tape (Kick's recording while it's still being written, or a YouTube live stream): when
// playback reaches the live edge, a toast says so and offers destiny.gg's bigscreen with that
// stream up (Destiny's own, or the embed's: bigscreen#kick/<channel>). Speed goes back to 1×,
// since there's nothing left to catch up on. Shown once; again only after falling 2 min behind.
import { state } from "./state";
import { toast } from "./chapters";
import type { Vod } from "../lib/types";

const EDGE = 30; // seconds from the end that count as caught up (Kick's recording reloads every ~15 s)
const AGAIN = 120;
let shownFor: Vod | null = null, shown = false;

export function bigscreenUrl(channel: string | undefined): string {
  return !channel || channel === "destiny" ? "https://www.destiny.gg/bigscreen" : `https://www.destiny.gg/bigscreen#kick/${encodeURIComponent(channel)}`;
}

// A live link opened after the stream ended (a shared one, a bookmark) is an ordinary recording:
// asked once per tape against data/live-now.json, which the updater keeps current. Kick's playlist
// is still reloaded (harmless), but there's no live edge to catch up with.
let askedFor: Vod | null = null;
interface LiveNow { live?: boolean; kick_src?: string | null; youtube?: string | null; embeds?: { src: string }[] }
function stillLive(v: Vod): void {
  if (askedFor === v) return;
  askedFor = v;
  fetch(`data/live-now.json?t=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<LiveNow>) : null))
    .then((d) => {
      if (!d) return;
      const on = v.kick ? (d.live && d.kick_src === v.kick) || !!d.embeds?.some((e) => e.src === v.kick) : !!d.live && d.youtube === v.id;
      if (!on) v.live = false;
    })
    .catch(() => {});
}

export function liveTick(t: number): void {
  if (state.vod?.live) stillLive(state.vod);
  const v = state.vod, p = state.player;
  if (!v || !v.live || !p || !state.ready) return;
  if (shownFor !== v) { shownFor = v; shown = false; }
  const behind = (p.getDuration() || 0) - t;
  if (behind > AGAIN) shown = false;
  if (shown || behind > EDGE || p.getPlayerState() !== 1) return;
  shown = true;
  if (p.getPlaybackRate() > 1) p.setPlaybackRate(1);
  const who = !v.channel || v.channel === "destiny" ? "Destiny" : v.channel;
  toast(`You've caught up with ${who} live.`, ["WATCH ON BIGSCREEN", () => { window.open(bigscreenUrl(v.channel), "_blank", "noopener"); }], 30000);
}
