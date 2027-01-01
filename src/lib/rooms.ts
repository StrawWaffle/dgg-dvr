// Watching together: what the browser works out by itself (player/room.ts has the rest; the server
// is auth/src/rooms.ts). Kept apart for its tests.

/** Where the room's tape is: at `at` seconds at the server's time `ts` (ms), going at `rate` when playing. */
export interface Play { at: number; playing: boolean; rate: number; ts: number }
export interface Person { id: string; name: string; guest: boolean; flairs?: string[]; host: boolean; control: boolean }
export interface Said { id: number; from: string; name: string; guest: boolean; flairs?: string[]; text: string; ts: number }

export const placeAt = (p: Play, serverNow: number) => (p.playing ? p.at + ((serverNow - p.ts) / 1000) * p.rate : p.at);

/** Which tape a query of the player's names, whatever else is in it: two links to one stream are the same. */
export function tapeKey(query: string): string {
  const q = new URLSearchParams(query);
  const kick = q.get("kick");
  return kick ? `kick ${/\/([\w-]+)\/media\//.exec(kick)?.[1] ?? kick}` : q.get("chat") ? `chat ${q.get("chat")} ${q.get("len") ?? ""}` : q.get("v") ? `v ${q.get("v")}` : "";
}
const SAYS_WHICH = ["v", "kick", "start", "exp", "live", "ch", "chat", "len", "film", "run", "title", "nochat"];
/** The parts of a player's address that say which tape it is. */
export function tapeQuery(url: string): string {
  const q = new URL(url, "http://x").searchParams, out = new URLSearchParams();
  for (const k of SAYS_WHICH) { const v = q.get(k); if (v) out.set(k, v); }
  return out.toString();
}

/** What the player was doing at the last look: its place, the clock then, whether it plays, its speed. */
export interface Look { t: number; w: number; on: boolean; rate: number }
/** Whether somebody did something to the player between two looks (rather than it just playing on or
 * waiting for data): moved it, started or stopped it, or changed its speed. */
export function touched(a: Look, b: Look): boolean {
  if (a.on !== b.on || a.rate !== b.rate) return true;
  const gone = b.t - a.t, could = a.on ? ((b.w - a.w) / 1000) * a.rate : 0;
  return gone < -1 || gone > could + 1.5;
}

/** How to get back to the room's place, `gap` seconds ahead of here (behind: below 0), while playing: a
 * little faster or slower for a small gap, which nobody hears as a break, and a jump for a big one. As
 * Glorp catches up with live. 1: in step. going: it's already at it, and goes on until it's close. */
export function keepUp(gap: number, going: boolean): number | "jump" {
  const a = Math.abs(gap);
  if (a > (gap > 0 ? 8 : 2)) return "jump"; // back is quick: it has just been played
  return a > .8 || (going && a > .25) ? (gap > 3 ? 1.5 : gap > 0 ? 1.25 : .75) : 1;
}
/** The player's speed nearest to `want` on its side of the room's speed `base`; null: it has none. */
export function speedFor(rates: number[], base: number, want: number): number | null {
  if (want === base) return base;
  const fit = rates.filter((r) => (want > base ? r > base && r <= want : r < base && r >= want));
  return fit.length ? (want > base ? Math.max(...fit) : Math.min(...fit)) : null;
}
/** Seconds until `gap` is made up at `rate`; the room goes on at `base`, or waits (0). */
export const madeUpIn = (gap: number, rate: number, base: number) => (rate > base ? gap / (rate - base) : Infinity);
/** "42 MIN", "1 H 5 MIN", "40 S", "3 S": rounded, so it doesn't change every second. */
export function about(s: number): string {
  if (s < 10) return `${Math.max(1, Math.round(s))} S`;
  if (s < 100) return `${Math.round(s / 10) * 10} S`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} MIN` : `${Math.floor(m / 60)} H${m % 60 ? ` ${m % 60} MIN` : ""}`;
}
