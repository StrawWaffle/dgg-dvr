// What's live now, for the overview and the player: the home server's /now.json (scripts/live_addon.py,
// answered from what it keeps, so it's current to the minute), or the site's data/live-now.json when
// that doesn't answer. Both have Destiny's state and the Kick recordings the watcher follows; only
// /now.json has "top", chat's embeds on every platform.
import { kickWatchUrl } from "./links";

/** The home server, for what a static site can't do. */
export const HOME = "https://dgg-dvr-stremio.strawwaffle.dev";
export const NOW_URL = HOME + "/now.json";

/** A Kick channel's recording as Kick writes it (the watcher follows chat's top Kick embeds and anythingelse). */
export interface LiveRec { channel: string; src: string; start?: number | null; title?: string }
/** One of chat's embeds now, most watched first (rank 0). */
export interface TopEmbed {
  rank: number; platform: string; id: string; where: string; name: string; title: string; count: number;
  picture: string; bigscreen: string; youtube?: string; kick?: { src: string; start?: number | null; title?: string };
}
export interface LiveNow {
  live: boolean; start?: number | null; kick_start?: number | null; title?: string; kick_src?: string | null; ended?: number;
  youtube?: string | null; youtube_start?: number | null; embeds?: LiveRec[]; top?: TopEmbed[];
  /** /now.json only: the LWOD sheet's rows for his YouTube stream so far, seconds on YouTube's clock
   * (the watcher reads the sheet every few minutes while he's live and for a few hours after). A
   * draft: the editors add, fix and retime rows until the week is done. */
  chapters?: [t: number, label: string, row?: string][]; chapters_checked?: number;
}

/** The live data, or null when neither answers. The first time on the overview, what its page asked
 * for as it loaded (index.astro, window.dvrNow). */
export async function fetchNow(): Promise<LiveNow | null> {
  const w = globalThis as { dvrNow?: Promise<LiveNow | null> };
  if (w.dvrNow) {
    const early = await w.dvrNow;
    w.dvrNow = undefined;
    if (early) return early;
  }
  for (const url of [NOW_URL, `data/live-now.json?t=${Math.floor(Date.now() / 60000)}`]) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (r.ok) return await r.json() as LiveNow;
    } catch { /* the next one */ }
  }
  return null;
}

/** Runs `fn` every `ms` while the page is visible; shown again after more than `soon` ms, at once. */
export function whileVisible(fn: () => void, ms: number, soon = 15000): void {
  let timer: ReturnType<typeof setInterval> | undefined, last = Date.now();
  const run = () => { last = Date.now(); fn(); };
  const arm = () => { clearInterval(timer); timer = setInterval(run, ms); };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { clearInterval(timer); timer = undefined; return; }
    if (Date.now() - last > soon) run();
    arm();
  });
  if (!document.hidden) arm();
}

/** Where a live embed plays: Kick's growing recording in the player with destiny.gg chat (from `t`
 * seconds in), a YouTube video in the player, anything else on destiny.gg's bigscreen in a new tab. */
export function embedTarget(e: TopEmbed, t = 0): { href: string; external: boolean } {
  if (e.platform === "kick" && e.kick?.src) {
    const title = `${e.id}: ${(e.kick.title || e.title || "").trim() || "live"}`;
    return { href: kickWatchUrl({ src: e.kick.src, start: e.kick.start ?? null, title, live: true, channel: e.id.toLowerCase() }, t), external: false };
  }
  if (e.platform === "youtube" && e.youtube) return { href: "watch.html?" + new URLSearchParams({ v: e.youtube, live: "1" }), external: false };
  return { href: e.bigscreen, external: true };
}

/** A Kick channel's live recording (anythingelse's button), as a top embed would carry it. */
export function liveRec(d: LiveNow, channel: string): LiveRec | null {
  return d.embeds?.find((e) => e.channel.toLowerCase() === channel && e.src) ?? null;
}
