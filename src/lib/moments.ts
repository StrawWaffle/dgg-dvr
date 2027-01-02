// What happened in chat, read from its own lines: nukes (a moderator's !nuke, and Bot saying whom it
// hit), the moments an emote took over, and destiny.gg's polls, which the logs don't have
// (data/polls, scripts/polls.py). The player shows them over the activity strip and beside the
// video (player/moments.ts).
import type { ChatMessage } from "./types";

// ---------- nukes ----------
/** A phrase nuked in chat: everyone who had just typed it was muted (a mega nuke: banned), and so
 * was everyone who typed it in the next five minutes. */
export interface Nuke {
  ts: number;
  /** As the moderator typed it, or as Bot repeats it; null when neither is in the logs. */
  phrase: string | null;
  by: string | null;
  mega: boolean;
  /** Hit when it dropped. */
  victims: number;
  /** When each one after that was caught. */
  caught: number[];
  /** Called off (!aegis): when, and how many Bot let go. */
  lifted: { ts: number; users: number } | null;
}

const COMMAND = /^!(mega)?nuke\s+(?:\d+[smhdwy]\s+)?(\S.*)$/i;
const DROP = /^Dropping the NUKE on (\d+) victims?/i;
const CAUGHT = /for using a recently (mega )?nuked phrase \(([\s\S]+)\)\.?\s*$/i;
const LIFTED = /^Removing nuked phrases! Unmuting (\d+) users?/i;
const COMMAND_LAG = 30, CATCH = 360, LIFT = 660; // seconds

/** A phrase without a pattern's closing flags, which Bot adds: /\bta\b/ and /\bta\b/i are one. */
const same = (s: string) => s.trim().toLowerCase().replace(/^(\/.*\/)[a-z]*$/, "$1");

/** The nukes in these lines (in order of time). */
export function nukesIn(msgs: Iterable<ChatMessage>): Nuke[] {
  const out: Nuke[] = [];
  let asked: { ts: number; by: string; mega: boolean; phrase: string } | null = null;
  for (const m of msgs) {
    if (m.event) continue;
    if (m.nick.toLowerCase() !== "bot") {
      if (m.text[0] !== "!" || !m.flairs.some((f) => f === "moderator" || f === "admin")) continue;
      const c = COMMAND.exec(m.text.trim());
      if (c) asked = { ts: m.ts, by: m.nick, mega: !!c[1], phrase: c[2]!.trim() };
      continue;
    }
    const drop = DROP.exec(m.text);
    if (drop) {
      const a = asked && m.ts - asked.ts <= COMMAND_LAG ? asked : null;
      out.push({ ts: m.ts, phrase: a?.phrase ?? null, by: a?.by ?? null, mega: !!a?.mega, victims: +drop[1]!, caught: [], lifted: null });
      asked = null;
      continue;
    }
    const hit = CAUGHT.exec(m.text);
    if (hit) {
      const near = out.filter((n) => m.ts - n.ts <= CATCH);
      const n = near.findLast((x) => x.phrase !== null && same(x.phrase) === same(hit[2]!)) ?? near.findLast((x) => x.phrase === null);
      if (!n) continue;
      n.phrase ??= hit[2]!;
      if (hit[1]) n.mega = true;
      n.caught.push(m.ts);
      continue;
    }
    const lift = LIFTED.exec(m.text);
    if (lift) {
      const n = out.findLast((x) => !x.lifted && m.ts - x.ts <= LIFT);
      if (n) n.lifted = { ts: m.ts, users: +lift[1]! };
    }
  }
  return out;
}

/** How many a nuke had hit by ts. */
export const hitBy = (n: Nuke, ts: number) => n.victims + n.caught.filter((t) => t <= ts).length;

/** The nuke to show at ts: from its drop while it's catching people (20 s at least, a minute at
 * most), and again when it's called off. */
export function nukeAt(list: Nuke[], ts: number): Nuke | null {
  return list.findLast((n) => {
    if (n.lifted && ts >= n.lifted.ts && ts < n.lifted.ts + 10) return true;
    if (ts < n.ts || (n.lifted && ts >= n.lifted.ts)) return false;
    const last = n.caught.findLast((t) => t <= ts) ?? n.ts;
    return ts < Math.min(n.ts + 60, Math.max(n.ts + 20, last + 8));
  }) ?? null;
}

// ---------- emotes ----------
/** Seconds to a slot: emotes are counted by how many different people used them in each. */
export const SLOT = 15;
/** Who used which emote when: slot (unix time / SLOT) -> emote -> nicks. Adding the same lines
 * twice changes nothing, so a live piece can be read again. */
export type Tally = Map<number, Map<string, Set<string>>>;

export function tallyEmotes(into: Tally, msgs: ChatMessage[], emoteAt: (word: string, ts: number) => string | null): void {
  for (const m of msgs) {
    if (m.event) continue;
    const k = Math.floor(m.ts / SLOT);
    for (const word of m.text.split(/\s+/)) {
      const e = word && emoteAt(word, m.ts);
      if (!e) continue;
      let slot = into.get(k);
      if (!slot) into.set(k, (slot = new Map()));
      let who = slot.get(e);
      if (!who) slot.set(e, (who = new Set()));
      who.add(m.nick);
    }
  }
}

/** An emote's moment: in the 15 s from ts, n people used it. */
export interface Peak { ts: number; emote: string; n: number; score: number }
const PEAK_MIN = 6, PER_EMOTE = 2;

/** The moments an emote took over, best first: many people at once, far above how often that emote
 * is used in this stream, so one that's always around doesn't fill the list. At most `max`, `gap`
 * seconds apart. */
export function peaks(tally: Tally, max: number, gap: number): Peak[] {
  const total = new Map<string, number>();
  for (const slot of tally.values()) for (const [e, who] of slot) total.set(e, (total.get(e) ?? 0) + who.size);
  const all: Peak[] = [];
  for (const [k, slot] of tally) for (const [emote, who] of slot) {
    const n = who.size;
    if (n < PEAK_MIN) continue;
    const usual = (total.get(emote)! - n) / Math.max(1, tally.size - 1);
    all.push({ ts: k * SLOT, emote, n, score: n * Math.log2(1 + n / (usual + 1)) });
  }
  all.sort((a, b) => b.score - a.score || a.ts - b.ts);
  const out: Peak[] = [], used = new Map<string, number>();
  for (const p of all) {
    if (out.length >= max) break;
    if ((used.get(p.emote) ?? 0) >= PER_EMOTE || out.some((q) => Math.abs(q.ts - p.ts) < gap)) continue;
    used.set(p.emote, (used.get(p.emote) ?? 0) + 1);
    out.push(p);
  }
  return out;
}

/** The stream's emotes, most used first (one person counts once per slot). */
export function topEmotes(tally: Tally): [emote: string, uses: number][] {
  const total = new Map<string, number>();
  for (const slot of tally.values()) for (const [e, who] of slot) total.set(e, (total.get(e) ?? 0) + who.size);
  return [...total].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** How many people used any of these emotes in a slot. */
export function usersOf(tally: Tally, slot: number, emotes: string[]): number {
  const s = tally.get(slot);
  if (!s) return 0;
  if (emotes.length === 1) return s.get(emotes[0]!)?.size ?? 0;
  const who = new Set<string>();
  for (const e of emotes) for (const n of s.get(e) ?? []) who.add(n);
  return who.size;
}

// ---------- polls ----------
/** data/polls/<month>.json: [unix start, seconds it ran, question, options, votes, weighted by sub tier, who started it]. */
export type PollRow = [start: number, secs: number, question: string, options: string[], votes: number[], weighted: 0 | 1, by: string];

const RESULTS = 15; // seconds the result stays up
/** The poll to show at ts: while it runs, then its result for a while. */
export function pollAt(list: PollRow[], ts: number): { poll: PollRow; left: number } | null {
  const poll = list.findLast(([a, secs]) => ts >= a && ts < a + secs + RESULTS);
  return poll ? { poll, left: Math.max(0, Math.ceil(poll[0] + poll[1] - ts)) } : null;
}

// ---------- TTS ----------
/** data/tts/<month>.json: a donation being read out on stream: [unix start, seconds, donor ("" when chat didn't show it), cents, text, its number on destiny.gg/tts, 1: not signed in]. */
export type TtsRow = [start: number, secs: number, nick: string, cents: number, text: string, id: number, guest?: 1];
/** Seconds from the player's log to the voice in the recording, the stream's own delay: measured against the
 * recordings' sound for 64 read-outs in 17 streams (Dec 2026), 3 to 6.5 s, much the same all through one stream. */
export const TTS_LAG = 5;
const TTS_MIN = 3; // the shortest ones stay up long enough to read

/** The donation being read out at ts. */
export const ttsAt = (list: TtsRow[], ts: number): TtsRow | null => {
  const r = list.findLast(([a]) => a <= ts);
  return r && ts < r[0] + Math.max(r[1], TTS_MIN) ? r : null;
};
/** Its words, and the [voices] and <sounds> among them apart. */
export const ttsParts = (text: string): { text: string; tag: boolean }[] =>
  text.split(/(\[[^\]\n]{1,40}\]|<[^>\n]{1,40}>)/).map((t, i) => ({ text: t, tag: i % 2 === 1 })).filter((p) => p.text);

/** The months (UTC, "2026-12") between two moments. */
export function monthsOf(from: number, to: number): string[] {
  const out: string[] = [], d = new Date(from * 1000);
  for (let y = d.getUTCFullYear(), m = d.getUTCMonth(); Date.UTC(y, m) / 1000 <= to; m++) {
    if (m === 12) { y++; m = 0; }
    out.push(`${y}-${String(m + 1).padStart(2, "0")}`);
  }
  return out;
}
