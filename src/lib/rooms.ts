// Watching together: what the browser works out by itself (player/room.ts has the rest; the server
// is auth/src/rooms.ts). Kept apart for its tests.

/** Where the room's tape is: at `at` seconds at the server's time `ts` (ms), going at `rate` when playing. */
export interface Play { at: number; playing: boolean; rate: number; ts: number }
export interface Person { id: string; name: string; guest: boolean; host: boolean; control: boolean }
export interface Said { id: number; from: string; name: string; guest: boolean; text: string; ts: number }

export const placeAt = (p: Play, serverNow: number) => (p.playing ? p.at + ((serverNow - p.ts) / 1000) * p.rate : p.at);

/** Which tape a query of the player's names, whatever else is in it: two links to one stream are the same. */
export function tapeKey(query: string): string {
  const q = new URLSearchParams(query);
  const kick = q.get("kick");
  return kick ? `kick ${/\/([\w-]+)\/media\//.exec(kick)?.[1] ?? kick}` : q.get("chat") ? `chat ${q.get("chat")} ${q.get("len") ?? ""}` : q.get("v") ? `v ${q.get("v")}` : "";
}
const SAYS_WHICH = ["v", "kick", "start", "exp", "live", "ch", "chat", "len", "film", "run", "title"];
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

/** The last word of what's typed, finished: names of emotes and people, the next one at each try. */
export function complete(text: string, words: string[], n: number): string | null {
  const m = /(^|\s)(@?)(\S+)$/.exec(text);
  if (!m) return null;
  const low = m[3]!.toLowerCase(), hits = words.filter((w) => w.toLowerCase().startsWith(low)).sort((a, b) => a.length - b.length || a.localeCompare(b));
  return hits.length ? text.slice(0, text.length - m[3]!.length) + hits[n % hits.length]! + " " : null;
}
