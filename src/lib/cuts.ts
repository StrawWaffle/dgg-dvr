// A video cut from streams (data/edits.json, scripts/edits.py): which moment each part of it shows. In the
// player such a tape has a clock of its own that starts at the first moment and runs straight through; what was
// said in chat is put where its moment is in the video, so the rest of the page needn't know about the cuts.
import type { ChatMessage } from "./types";
import type { TtsRow, PollRow } from "./moments";

/** From second a to b the video shows what was streamed from the unix time `moment` on. */
export type Cut = [a: number, b: number, moment: number];
/** data/edits.json: title, published, length in seconds, and its cuts in order. */
export interface Edit { t: string; p: number; d: number; c: Cut[] }
export type Edits = Record<string, Edit>;

/** Where the tape's own clock starts. */
export const clockOf = (cuts: Cut[]): number => Math.round(cuts[0]![2] - cuts[0]![0]);

/** The cut at second t, or the last one before it (between two: something not from a stream). */
export const cutAt = (cuts: Cut[], t: number): Cut => cuts.findLast(([a]) => a <= t) ?? cuts[0]!;
/** The moment of the stream that second t of the video shows. */
export const momentAt = (cuts: Cut[], t: number): number => { const [a, b, m] = cutAt(cuts, t); return m + Math.min(Math.max(t, a), b) - a; };

/** Real time from..to that the video shows within its seconds a..b, and what to add to get the tape's own clock. */
export interface Stretch { from: number; to: number; add: number }
export function stretches(cuts: Cut[], a = 0, b = Infinity): Stretch[] {
  const start = clockOf(cuts), out: Stretch[] = [];
  for (const [x, y, m] of cuts) {
    const p = Math.max(a, x), q = Math.min(b, y);
    if (p < q) out.push({ from: m + p - x, to: m + q - x, add: Math.round(start + x - m) });
  }
  return out;
}
/** A cut at second `at` of the video: how much of the stream is left out there, in seconds (below 0: it goes back), from..to
 * in real time. */
export interface Gap { at: number; skip: number; from: number; to: number }
export const gaps = (cuts: Cut[]): Gap[] => cuts.slice(1).flatMap(([at, , to], i) => {
  const [a, b, m] = cuts[i]!, from = m + b - a, skip = Math.round(to - from);
  return skip ? [{ at, skip, from, to }] : [];
});
const DAY = 6 * 3600; // further apart than this: another stream
/** "9 SECONDS CUT"; `date` names the day of a moment, for a cut to another stream. */
export function gapText({ skip, to }: Gap, date: (ts: number) => string): string {
  const s = Math.abs(skip), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  if (s > DAY) return `CUT TO ${date(to)}`;
  const long = s < 60 ? `${s} ${s === 1 ? "SECOND" : "SECONDS"}` : h ? `${h} H${m ? ` ${m} MIN` : ""}` : `${m} MIN${s % 60 ? ` ${s % 60} S` : ""}`;
  return skip < 0 ? `BACK ${long}` : `${long} CUT`;
}
/** What to ask the chat logs for: these stretches, those near each other together (up to `most` seconds). */
export function asks(list: Pick<Stretch, "from" | "to">[], most: number, near = 600): [from: number, to: number][] {
  const out: [number, number][] = [];
  for (const { from, to } of [...list].sort((x, y) => x.from - y.from)) {
    const last = out.at(-1), a = Math.floor(from), b = Math.ceil(to);
    if (last && a - last[1] <= near && Math.max(b, last[1]) - last[0] <= most) last[1] = Math.max(last[1], b);
    else if (!last || b > last[1]) out.push([last ? Math.max(a, last[1]) : a, b]); // never the same second twice
  }
  return out;
}

const within = <T>(list: Stretch[], rows: T[], ts: (r: T) => number, put: (r: T, s: Stretch) => T): T[] =>
  list.flatMap((s) => rows.filter((r) => ts(r) >= s.from && ts(r) < s.to).map((r) => put(r, s)));
/** Chat's messages on the tape's own clock. */
export const cutChat = (list: Stretch[], msgs: ChatMessage[]): ChatMessage[] =>
  within(list, msgs, (m) => m.ts, (m, s) => ({ ...m, ts: m.ts + s.add })).sort((x, y) => x.ts - y.ts || x.n - y.n);
/** Polls that began in the video. */
export const cutPolls = (list: Stretch[], rows: PollRow[]): PollRow[] => within(list, rows, (r) => r[0], ([ts, ...rest], s) => [ts + s.add, ...rest]);
/** Donations read out in it (heard `lag` seconds after their time), as far as they're in. */
export const cutReads = (list: Stretch[], rows: TtsRow[], lag: number): TtsRow[] =>
  list.flatMap((s) => rows.filter((r) => r[0] + lag < s.to && r[0] + r[1] + lag > s.from + 1).map(([ts, secs, ...rest]): TtsRow => {
    const a = Math.max(ts, s.from - lag), b = Math.min(ts + secs, s.to - lag);
    return [a + s.add, b - a, ...rest];
  })).sort((x, y) => x[0] - y[0]);

/** The videos with something from a stream that ran from..to, and the first such moment of each; newest first. */
export const editsFrom = (edits: Edits, from: number, to: number): { id: string; edit: Edit; at: number }[] =>
  Object.entries(edits).flatMap(([id, edit]) => {
    const mine = edit.c.filter(([a, b, m]) => m >= from && m < to && b - a >= 20);
    return mine.length && mine.reduce((n, [a, b]) => n + b - a, 0) >= 60 ? [{ id, edit, at: mine[0]![2] }] : [];
  }).sort((x, y) => y.edit.p - x.edit.p);
