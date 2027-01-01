// A live tape (Kick's recording while it's still being written, or a YouTube live stream): when
// playback reaches the live edge, a toast says so and offers destiny.gg's bigscreen with that
// stream up (Destiny's own, or the embed's: bigscreen#kick/<channel>). Speed goes back to 1×,
// since there's nothing left to catch up on. Shown once; again only after falling 2 min behind.
import { state } from "./state";
import { toast } from "./chapters";
import type { Vod } from "../lib/types";
import { fetchNow } from "../lib/now";
import { chaptersChanged } from "./chapters";
import type { Chapter } from "../lib/types";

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
function stillLive(v: Vod): void {
  if (askedFor === v) return;
  askedFor = v;
  void fetchNow().then((d) => {
    if (!d) return;
    const on = v.kick ? (d.live && d.kick_src === v.kick) || !!d.embeds?.some((e) => e.src === v.kick)
      : (!!d.live && d.youtube === v.id) || !!d.top?.some((e) => e.youtube === v.id);
    if (on) return;
    if (!v.kick) { v.live = false; return; }
    // A channel chat isn't watching: live as long as Kick's recording of it grows.
    const was = state.player?.getDuration() ?? 0;
    setTimeout(() => { if (state.vod === v && state.ready && state.player!.getDuration() <= was + 5) v.live = false; }, 90_000);
  });
}

// Destiny's stream while it's on (and Kick's copy for a few hours after): the LWOD sheet's rows so
// far, from /now.json, asked every minute while it plays. The rows link his YouTube stream, so on
// Kick's recording they move by the difference between the two go-live times. A tape with chapters
// of its own (from the index) never asks; any other tape asks once and stops.
const SHEET_EVERY = 60000;
let sheetFor: Vod | null = null, sheetNext = 0, sheetOff = false;
function sheetTick(): void {
  const v = state.vod;
  if (!v || !v.custom || v.clock || !(v.kick || v.live) || (v.chapters.length && !v.draftChapters)) return;
  if (sheetFor !== v) { sheetFor = v; sheetNext = 0; sheetOff = false; }
  if (sheetOff || Date.now() < sheetNext) return;
  sheetNext = Date.now() + SHEET_EVERY;
  void fetchNow().then((d) => {
    if (!d || state.vod !== v) return;
    const onKick = !!v.kick && !!d.kick_src && v.kick === d.kick_src, onYt = !v.kick && !!d.youtube && v.id === d.youtube;
    if (!onKick && !onYt) { sheetOff = true; return; }
    if (!d.chapters?.length) return;
    const shift = onKick ? (d.youtube_start || d.start || 0) - (d.kick_start || d.start || 0) : 0;
    const list: Chapter[] = d.chapters.map(([t, label, row]) => (row ? [Math.max(0, t + shift), label, row] : [Math.max(0, t + shift), label]));
    if (JSON.stringify(list) === JSON.stringify(v.chapters)) return;
    v.chapters = list; v.draftChapters = true;
    chaptersChanged();
  });
}

export function liveTick(t: number): void {
  sheetTick();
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
