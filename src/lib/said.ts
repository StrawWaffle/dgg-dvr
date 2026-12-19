// Searching what was said on stream (the captions), over the files scripts/said.mjs makes:
// the small index.json, then only the index shards holding the words searched for, then the hours
// of transcript whose lines a result shows. Loaded only once someone searches.

import { marks, matchLines, needsText, parse, tokens, type Line, type Node, type Query } from "./query";
export { matchLines, tokens, type Line } from "./query";

/** Whose a transcript is: "dy" Destiny on YouTube, "dk" Destiny on Kick, "ae" anythingelse, "ek" another
 * Kick channel chat embedded, "ey" a YouTube video chat embedded (scripts/said.mjs). */
export type Cat = "dy" | "dk" | "ae" | "ek" | "ey";
/** A transcript's recording when it isn't one of Destiny's indexed streams. */
export interface TapeInfo { ch: string; title: string; start: number; end: number; src?: string; exp?: number }
export interface SaidIndex {
  v: string; streams: [id: string, hours: number, hash: string, cat?: Cat, start?: number][]; shards: string[]; stop: string[];
  tapes?: Record<string, TapeInfo>;
}
/** A stretch of a stream where what was searched for was said; `t`, the line's second, once checked
 * against the text. */
export interface Moment { id: string; minute: number; minutes: number; t?: number }
export interface SaidResult {
  raw: string; // what was typed
  q: Query;
  words: string[]; prefixes: string[]; // to highlight
  common: string[];   // too common to look up (left out)
  unknown: string[];  // never said
  tooMany: string[];  // prefixes too many words start with (left out)
  moments: Moment[];  // newest stream first, then in order
  check: boolean;     // moments are only where it may be: verify() each recording's before showing it
  negMinutes: Map<string, number[]>; // per recording, minutes where something excluded may be said
  everywhere: boolean; // nothing searched for is rare enough to look up
}

export const MINUTES = 2048; // as scripts/said.mjs
const BASE = "data/said/";
/** Where the word index is: every stream's (all/) for admins, Destiny's own for the people with search
 * access (scripts/said.mjs). The sign-in marks the browser "all" for admins (auth/, src/lib/access.ts);
 * the server checks the files either way. */
const ADMIN = (() => { try { return localStorage.getItem("dvr:said") === "all"; } catch { return false; } })();
const INDEX = ADMIN ? BASE + "all/" : BASE;

/** A shard's postings for one word: "<word>\t<gaps>" lines, gaps in base 36. */
export function postings(shard: string, word: string): number[] {
  const at = ("\n" + shard).indexOf("\n" + word + "\t");
  if (at < 0) return [];
  return gaps(shard, at + word.length + 1);
}

function gaps(shard: string, from: number): number[] {
  const end = shard.indexOf("\n", from);
  const out: number[] = [];
  let k = 0;
  for (const g of shard.slice(from, end < 0 ? undefined : end).split(",")) out.push((k += parseInt(g, 36)));
  return out;
}

/** Which shard a word would be in: the last whose first word isn't after it. */
export function shardOf(shards: string[], word: string): number {
  let lo = 0, hi = shards.length - 1, at = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (shards[mid]! <= word) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at;
}

function lower(a: number[], x: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid]! < x) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Minutes (keys) where every list has one within `tol` minutes of the shortest list's. Lists rise. */
export function near(lists: number[][], tol = 1): number[] {
  if (!lists.length) return [];
  const [first, ...rest] = [...lists].sort((a, b) => a.length - b.length);
  return first!.filter((k) => rest.every((l) => { const i = lower(l, k - tol); return i < l.length && l[i]! <= k + tol; }));
}

/** Rising lists joined, rising, each key once. */
export function union(lists: number[][]): number[] {
  const all = lists.flat().sort((a, b) => a - b);
  return all.filter((k, i) => !i || k !== all[i - 1]);
}

/** Keys as moments, minutes next to each other joined. */
export function moments(keys: number[], streams: SaidIndex["streams"]): Moment[] {
  const out: Moment[] = [];
  let last = -2;
  for (const k of keys) {
    const prev = out[out.length - 1];
    if (prev && k === last + 1) prev.minutes++;
    else out.push({ id: streams[Math.floor(k / MINUTES)]![0], minute: k % MINUTES, minutes: 1 });
    last = k;
  }
  return out;
}

let index: Promise<SaidIndex> | null = null;
const shards = new Map<number, Promise<string>>();
const hours = new Map<string, Promise<Line[]>>();

/** A transcript file the site turned away: over the hourly limit for visitors not signed in (429),
 * or the search's index without being let in (403). See auth/. */
export class Refused extends Error {
  readonly status: number;
  constructor(status: number) { super(status === 429 ? "transcript limit" : "transcripts for signed-in people only"); this.status = status; }
}
const fail = (r: Response): never => { throw r.status === 429 || r.status === 403 ? new Refused(r.status) : new Error(`said ${r.status}`); };

let streams: Promise<Map<string, { hours: number; hash: string; all: boolean }>> | null = null;
/** Which streams have a transcript (streams.json, public; the player's SAID tab needs only this). */
function loadStreams() {
  // A stream whose lines are under all/t/ (not Destiny's own) counts only for admins: for anyone else
  // it has no transcript, so the player shows no SAID tab for it.
  streams ??= fetch(BASE + "streams.json").then((r) => (r.ok ? r.json() : fail(r)) as Promise<{ streams: [string, number, string, number?][] }>)
    .then((j) => new Map(j.streams.filter((s) => ADMIN || !s[3]).map(([id, hours, hash, all]) => [id, { hours, hash, all: !!all }])));
  streams.catch(() => { streams = null; });
  return streams;
}

export function loadIndex(): Promise<SaidIndex> {
  index ??= fetch(INDEX + "index.json").then((r) => (r.ok ? r.json() : fail(r)) as Promise<SaidIndex>);
  index.catch(() => { index = null; });
  return index;
}

async function shard(n: number): Promise<string> {
  const ix = await loadIndex();
  let p = shards.get(n);
  if (!p) {
    p = fetch(`${INDEX}i/${n}.txt?v=${ix.v}`).then((r) => (r.ok ? r.text() : fail(r)));
    shards.set(n, p);
    p.catch(() => shards.delete(n));
  }
  return p;
}

const PREFIX_SHARDS = 4, PREFIX_WORDS = 2000; // how far a word* reaches before it's too many

/** The minutes (keys) where a node may match, from the index alone; null: anywhere (too common). */
async function keysOf(n: Node, ix: SaidIndex, stop: Set<string>, r: SaidResult): Promise<number[] | null> {
  const word = async (w: string) => postings(await shard(shardOf(ix.shards, w)), w);
  switch (n.k) {
    case "word": {
      if (n.prefix) {
        const lo = shardOf(ix.shards, n.w), hi = shardOf(ix.shards, n.w + "\uffff");
        if (hi - lo >= PREFIX_SHARDS) { r.tooMany.push(n.w); return null; }
        const lists: number[][] = [];
        for (let i = lo; i <= hi; i++) {
          const text = "\n" + await shard(i);
          for (let at = text.indexOf("\n" + n.w); at >= 0 && lists.length < PREFIX_WORDS; at = text.indexOf("\n" + n.w, at + 1)) {
            lists.push(gaps(text, text.indexOf("\t", at) + 1));
          }
        }
        if (!lists.length && !ix.stop.some((w) => w.startsWith(n.w))) r.unknown.push(n.w + "*");
        return ix.stop.some((w) => w.startsWith(n.w)) ? null : union(lists);
      }
      if (stop.has(n.w)) { r.common.push(n.w); return null; }
      const l = await word(n.w);
      if (!l.length) r.unknown.push(n.w);
      return l;
    }
    case "phrase": {
      const ws = [...new Set(n.ws.filter((w): w is string => !!w && !stop.has(w)))];
      if (!ws.length) return null;
      const lists = await Promise.all(ws.map(word));
      ws.forEach((w, i) => { if (!lists[i]!.length) r.unknown.push(w); });
      return near(lists, 1 + Math.ceil(n.slop / 100));
    }
    case "near": {
      const [a, b] = await Promise.all([keysOf(n.a, ix, stop, r), keysOf(n.b, ix, stop, r)]);
      if (n.not || !b) return a;
      return a ? near([a, b], 1 + Math.ceil(n.n / 100)) : b;
    }
    case "and": {
      const lists = (await Promise.all(n.xs.map((x) => keysOf(x, ix, stop, r)))).filter((l): l is number[] => !!l);
      return lists.length ? near(lists) : null;
    }
    case "or": {
      const lists = await Promise.all(n.xs.map((x) => keysOf(x, ix, stop, r)));
      return lists.some((l) => !l) ? null : union(lists as number[][]);
    }
  }
}

/** Everything said that matches `query` (the syntax in query.ts), newest recording first. */
export async function search(query: string): Promise<SaidResult> {
  const ix = await loadIndex();
  const stop = new Set(ix.stop), q = parse(query);
  const r: SaidResult = { raw: query, q, ...marks(q), common: [], unknown: [], tooMany: [], moments: [], check: needsText(q.pos), negMinutes: new Map(), everywhere: false };
  const keys = q.pos ? await keysOf(q.pos, ix, stop, r) : [];
  r.common = [...new Set(r.common)]; r.unknown = [...new Set(r.unknown)];
  if (!keys) { r.everywhere = !!q.pos; return r; } // only words too common to look up
  // Excluded: a word drops every recording that says it; a phrase, those where its text says so.
  const out = new Set<number>(), negs = new Map<number, number[]>();
  for (const n of q.neg) {
    if (n.k === "word" && !n.prefix && stop.has(n.w)) { r.common.push("-" + n.w); continue; }
    const k = await keysOf(n, ix, stop, { ...r, common: [], unknown: [], tooMany: [] });
    if (!k) continue;
    for (const key of k) {
      const s = Math.floor(key / MINUTES);
      if (n.k === "word") out.add(s);
      else { let l = negs.get(s); if (!l) negs.set(s, (l = [])); l.push(key % MINUTES); }
    }
  }
  const inTime = (s: number) => {
    const start = ix.streams[s]![4];
    return start === undefined || ((q.from === null || start >= q.from) && (q.to === null || start < q.to));
  };
  r.moments = moments(keys.filter((k) => { const s = Math.floor(k / MINUTES); return !out.has(s) && inTime(s); }), ix.streams);
  for (const [s, l] of negs) r.negMinutes.set(ix.streams[s]![0], l);
  if (r.moments.some((m) => r.negMinutes.has(m.id))) r.check = true;
  return r;
}

/** A recording's moments, checked against its transcript: where the query really matches (phrases,
 * NEAR), and none if it says something excluded. Fetches only the hours the index pointed at. */
const checked = new Map<string, Promise<Moment[]>>(); // query + recording -> its moments, once checked

export function verify(r: SaidResult, id: string): Promise<Moment[]> {
  const key = `${r.raw}\u0000${id}`;
  let p = checked.get(key);
  if (!p) { p = check(r, id); checked.set(key, p); p.catch(() => checked.delete(key)); }
  return p;
}

async function check(r: SaidResult, id: string): Promise<Moment[]> {
  const hs = new Set<number>();
  const around = (minute: number, minutes: number) => {
    for (let h = Math.floor(Math.max(0, minute - 3) / 60); h <= Math.floor((minute + minutes + 3) / 60); h++) hs.add(h);
  };
  for (const m of r.moments) if (m.id === id) around(m.minute, m.minutes);
  for (const m of r.negMinutes.get(id) ?? []) around(m, 1);
  const lines = (await Promise.all([...hs].sort((a, b) => a - b).map((h) => hour(id, h)))).flat();
  return matchLines(lines, r.q).map((i) => ({ id, minute: Math.floor(lines[i]!.t / 60), minutes: 1, t: lines[i]!.t }));
}

/** How many transcript hours verify() would fetch for a recording, to pace checking. */
export function hoursFor(r: SaidResult, id: string): number {
  const hs = new Set<number>();
  for (const m of r.moments) if (m.id === id) hs.add(Math.floor(m.minute / 60));
  return hs.size;
}

/** Whether a stream has a transcript, and its hours. */
export async function transcriptOf(id: string): Promise<{ hours: number; hash: string } | null> {
  return (await loadStreams()).get(id) ?? null;
}

/** Hour h of a stream's transcript. */
export async function hour(id: string, h: number): Promise<Line[]> {
  const key = `${id}/${h}`;
  let p = hours.get(key);
  if (!p) {
    const t = await transcriptOf(id);
    p = !t || h >= t.hours ? Promise.resolve([]) : fetch(`${BASE}${t.all ? "all/" : ""}t/${encodeURIComponent(id)}/${h}.txt?v=${t.hash}`)
      .then((r) => (r.ok ? r.text() : fail(r)))
      .then(parseLines);
    hours.set(key, p);
    p.catch(() => hours.delete(key));
  }
  return p;
}

export function parseLines(text: string): Line[] {
  const out: Line[] = [];
  for (const l of text.split("\n")) {
    const tab = l.indexOf("\t");
    if (tab > 0) out.push({ t: +l.slice(0, tab), text: l.slice(tab + 1) });
  }
  return out;
}

/** How many of the words (and word beginnings) a line has. */
export function score(text: string, words: string[], prefixes: string[] = []): number {
  const have = tokens(text);
  return words.filter((w) => have.includes(w)).length + prefixes.filter((p) => have.some((w) => w.startsWith(p))).length;
}

/** The line of a moment that has the most of the words, with the lines either side of it. */
export async function quote(m: Moment, words: string[], prefixes: string[] = []): Promise<{ line: Line; before: Line | null; after: Line | null } | null> {
  const a = m.minute * 60, e = (m.minute + m.minutes) * 60;
  const h0 = Math.floor(Math.max(0, a - 60) / 3600), h1 = Math.floor((e + 60) / 3600);
  const lines: Line[] = [];
  for (let h = h0; h <= h1; h++) lines.push(...await hour(m.id, h));
  let best = m.t === undefined ? -1 : lines.findIndex((l) => l.t === m.t), bestScore = 0;
  if (best < 0) lines.forEach((l, i) => {
    if (l.t < a - 60 || l.t >= e + 60) return;
    const n = score(l.text, words, prefixes);
    const s = n * 2 + (l.t >= a && l.t < e ? 1 : 0); // inside the moment wins a tie
    if (n && s > bestScore) { bestScore = s; best = i; }
  });
  if (best < 0) return null;
  return { line: lines[best]!, before: lines[best - 1] ?? null, after: lines[best + 1] ?? null };
}

/** The end of a line before a quote, or the start of one after it, cut to about n characters at a word. */
export function clip(text: string, n: number, end: boolean): string {
  if (text.length <= n) return text;
  if (end) { const t = text.slice(-n); return "…" + t.slice(t.indexOf(" ") + 1); }
  const t = text.slice(0, n); return t.slice(0, t.lastIndexOf(" ")) + "…";
}

const WORD = /[\p{L}\p{N}'’]+/gu;
const wanted = (m: string, words: Set<string>, prefixes: string[]) => tokens(m).some((w) => words.has(w) || prefixes.some((p) => w.startsWith(p)));

/** Where the first of the words searched for is in a text, or -1. */
export function firstMarked(text: string, words: string[], prefixes: string[] = []): number {
  const want = new Set(words);
  for (const m of text.matchAll(WORD)) if (wanted(m[0], want, prefixes)) return m.index!;
  return -1;
}

/** Text as nodes with the searched-for words in <mark>. */
export function marked(text: string, words: string[], prefixes: string[] = []): DocumentFragment {
  const f = document.createDocumentFragment();
  const want = new Set(words);
  let last = 0;
  for (const m of text.matchAll(WORD)) {
    if (!wanted(m[0], want, prefixes)) continue;
    if (m.index! > last) f.append(text.slice(last, m.index));
    const k = document.createElement("mark");
    k.textContent = m[0];
    f.append(k);
    last = m.index! + m[0].length;
  }
  if (last < text.length) f.append(text.slice(last));
  return f;
}

/** Each transcript's category, by id. */
export async function cats(): Promise<Map<string, Cat>> {
  const ix = await loadIndex();
  return new Map(ix.streams.map((s) => [s[0], s[3] ?? "dy"]));
}

/** The last line starting at or before t (-1: before the first). */
export function lineAt(list: { t: number }[], t: number): number {
  let lo = 0, hi = list.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.t <= t + 0.5) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at;
}
