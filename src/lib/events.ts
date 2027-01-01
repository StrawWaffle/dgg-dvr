// What destiny.gg's chat showed between its messages and vyneer's logs leave out: deaths,
// donations with their TTS, subs and gifts, pinned messages, mutes and bans (data/events, scripts/events.py).
// They join the chat's lines as messages of their own (ChatMessage.event), so they replay,
// scroll and search like any other.
import type { ChatMessage } from "./types";

/** data/events/<day>.json: [time, kind, nick, flairs, text, ...]. */
export type EventRow = [ts: number, kind: string, nick: string, flairs: string[], text: string, a?: number, b?: string | number, guest?: 1];

export type ChatEvent =
  | { kind: "death" }
  | { kind: "donation"; cents: number; clip: string; guest?: true }
  | { kind: "sub"; tier: number; streak: number }
  | { kind: "gift"; tier: number; to: string }
  | { kind: "gifts"; tier: number; count: number }
  | { kind: ModKind; who: string };
/** What a moderator (or Bot) did to somebody, as chat words it. */
const MOD = { ban: "banned", unban: "unbanned", mute: "muted", unmute: "unmuted" } as const;
export type ModKind = keyof typeof MOD;
export const isMod = (kind: string): kind is ModKind => Object.hasOwn(MOD, kind);

/** The first day there is (UTC): Linkers' log, then our own collector's from 9 Nov 2026 (which adds deaths and pins). */
export const EVENTS_FROM = Date.UTC(2026, 0, 6) / 1000;

/** The days (UTC) that [from, to) touches. */
export function daysOf(from: number, to: number): string[] {
  const out: string[] = [];
  for (let d = Math.floor(from / 86400); d * 86400 < to; d++) out.push(new Date(d * 86400e3).toISOString().slice(0, 10));
  return out;
}

function eventOf([, kind, , , text, a, b, guest]: EventRow): ChatEvent | null {
  if (kind === "death") return { kind };
  if (kind === "donation") return { kind, cents: Number(a) || 0, clip: /^[\w-]+$/.test(String(b || "")) ? String(b) : "", ...(guest ? { guest: true as const } : {}) };
  if (kind === "sub") return { kind, tier: Number(a) || 1, streak: Number(b) || 0 };
  if (kind === "gift") return { kind, tier: Number(a) || 1, to: String(b || "") };
  if (kind === "gifts") return { kind, tier: Number(a) || 1, count: Number(b) || 1 };
  if (isMod(kind)) return { kind, who: text };
  return null;
}

/** Chat's lines with the events of [from, to) among them, in order. A pin marks the message it is
 * (or, if the logs missed that, adds it). */
export function withEvents(msgs: ChatMessage[], rows: EventRow[], from: number, to: number): ChatMessage[] {
  const out = [...msgs];
  for (const row of rows) {
    const [ts, kind, nick, flairs, text] = row;
    if (ts < from || ts >= to) continue;
    if (kind === "pin") {
      const m = out.find((x) => !x.event && Math.abs(x.ts - ts) <= 2 && x.nick === nick && x.text.trim() === text);
      if (m) m.pinned = true; else out.push({ ts, n: 1e6, nick, flairs, text, pinned: true });
      continue;
    }
    const event = eventOf(row);
    if (event) out.push({ ts, n: 1e6, nick, flairs, text: isMod(event.kind) ? modText(event.kind, text, nick) : text, event });
  }
  return out.sort((a, b) => a.ts - b.ts || a.n - b.n);
}

const modText = (kind: ModKind, who: string, by: string) => (kind === "unmute" && by === "System" ? `${who} has been unmuted.` : `${who} ${MOD[kind]} by ${by}.`);

/** A donation from somebody who wasn't signed in: the name is whatever they typed. */
export const isGuest = (m: ChatMessage) => m.event?.kind === "donation" && !!m.event.guest;

/** Where a donation's recording is: destiny.gg's own, which its chat plays too. */
export const ttsUrl = (clip: string) => `https://r2cdn.destiny.gg/tts/clips/${clip}.mp3`;
export const dollars = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
/** destiny.gg's colour step for an amount. */
export const amountStep = (cents: number) => [100, 50, 25, 10, 5].find((n) => cents >= n * 100) ?? 0;
export const tierName = (t: number) => `Tier ${["I", "II", "III", "IV", "V"][t - 1] ?? t}`;
