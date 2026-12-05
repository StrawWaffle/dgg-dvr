// Searching what was said on stream (the captions), over the files scripts/said.mjs makes:
// the small index.json, then only the index shards holding the words searched for, then the hours
// of transcript whose lines a result shows. Loaded only once someone searches.

/** Whose a transcript is: "dy" Destiny on YouTube, "dk" Destiny on Kick, "ae" anythingelse, "ek" another
 * Kick channel chat embedded, "ey" a YouTube video chat embedded (scripts/said.mjs). */
export type Cat = "dy" | "dk" | "ae" | "ek" | "ey";
/** A transcript's recording when it isn't one of Destiny's indexed streams. */
export interface TapeInfo { ch: string; title: string; start: number; end: number; src?: string; exp?: number }
export interface SaidIndex {
  v: string; streams: [id: string, hours: number, hash: string, cat?: Cat][]; shards: string[]; stop: string[];
  tapes?: Record<string, TapeInfo>;
}
/** A stretch of a stream where every word searched for was said within a minute of each other. */
export interface Moment { id: string; minute: number; minutes: number }
export interface SaidResult {
  words: string[];   // looked up
  common: string[];  // too common to look up (left out)
  unknown: string[]; // never said
  moments: Moment[]; // newest stream first, then in order
}
export interface Line { t: number; text: string }

export const MINUTES = 2048; // as scripts/said.mjs
const BASE = "data/said/";

/** Words as the index has them. Same as tokens() in scripts/said.mjs. */
export function tokens(text: string): string[] {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’]/g, "").match(/[a-z0-9]+/g) || [];
}

/** A shard's postings for one word: "<word>\t<gaps>" lines, gaps in base 36. */
export function postings(shard: string, word: string): number[] {
  const at = ("\n" + shard).indexOf("\n" + word + "\t");
  if (at < 0) return [];
  const end = shard.indexOf("\n", at);
  const out: number[] = [];
  let k = 0;
  for (const g of shard.slice(at + word.length + 1, end < 0 ? undefined : end).split(",")) out.push((k += parseInt(g, 36)));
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

/** Minutes (keys) where every list has a word within a minute of the first list's. Lists rise. */
export function near(lists: number[][]): number[] {
  if (!lists.length) return [];
  const [first, ...rest] = [...lists].sort((a, b) => a.length - b.length);
  const sets = rest.map((l) => new Set(l));
  return first!.filter((k) => sets.every((s) => s.has(k) || s.has(k - 1) || s.has(k + 1)));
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

export function loadIndex(): Promise<SaidIndex> {
  index ??= fetch(BASE + "index.json").then((r) => { if (!r.ok) throw new Error(`said ${r.status}`); return r.json() as Promise<SaidIndex>; });
  index.catch(() => { index = null; });
  return index;
}

async function shard(n: number): Promise<string> {
  const ix = await loadIndex();
  let p = shards.get(n);
  if (!p) {
    p = fetch(`${BASE}i/${n}.txt?v=${ix.v}`).then((r) => { if (!r.ok) throw new Error(`said ${r.status}`); return r.text(); });
    shards.set(n, p);
    p.catch(() => shards.delete(n));
  }
  return p;
}

/** Everything said where all the words of `query` come within a minute of each other. */
export async function search(query: string): Promise<SaidResult> {
  const ix = await loadIndex();
  const stop = new Set(ix.stop);
  const all = [...new Set(tokens(query))];
  const words = all.filter((w) => !stop.has(w)), common = all.filter((w) => stop.has(w));
  const lists = await Promise.all(words.map(async (w) => postings(await shard(shardOf(ix.shards, w)), w)));
  const unknown = words.filter((_, i) => !lists[i]!.length);
  return { words, common, unknown, moments: unknown.length ? [] : moments(near(lists), ix.streams) };
}

/** Whether a stream has a transcript, and its hours. */
export async function transcriptOf(id: string): Promise<{ hours: number; hash: string } | null> {
  const s = (await loadIndex()).streams.find((x) => x[0] === id);
  return s ? { hours: s[1], hash: s[2] } : null;
}

/** Hour h of a stream's transcript. */
export async function hour(id: string, h: number): Promise<Line[]> {
  const key = `${id}/${h}`;
  let p = hours.get(key);
  if (!p) {
    const t = await transcriptOf(id);
    p = !t || h >= t.hours ? Promise.resolve([]) : fetch(`${BASE}t/${encodeURIComponent(id)}/${h}.txt?v=${t.hash}`)
      .then((r) => { if (!r.ok) throw new Error(`said ${r.status}`); return r.text(); })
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

/** How many of the words a line has. */
export function score(text: string, words: string[]): number {
  const have = new Set(tokens(text));
  return words.filter((w) => have.has(w)).length;
}

/** The line of a moment that has the most of the words, with the lines either side of it. */
export async function quote(m: Moment, words: string[]): Promise<{ line: Line; before: Line | null; after: Line | null } | null> {
  const a = m.minute * 60, e = (m.minute + m.minutes) * 60;
  const h0 = Math.floor(Math.max(0, a - 60) / 3600), h1 = Math.floor((e + 60) / 3600);
  const lines: Line[] = [];
  for (let h = h0; h <= h1; h++) lines.push(...await hour(m.id, h));
  let best = -1, bestScore = 0;
  lines.forEach((l, i) => {
    if (l.t < a - 60 || l.t >= e + 60) return;
    const n = score(l.text, words);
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

/** Lines (sorted by time) that have all the words within `within` seconds of them, and one of the
 * words themselves; a match less than `within` after the last one is the same moment. */
export function findLines(lines: Line[], words: string[], within = 60, prefix?: string): number[] {
  const toks = lines.map((l) => tokens(l.text));
  const has = (ts: string[], w: string) => ts.includes(w) || (w === prefix && ts.some((x) => x.startsWith(w)));
  const out: number[] = [];
  let lo = 0, hi = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!words.some((w) => has(toks[i]!, w))) continue;
    const t = lines[i]!.t;
    if (out.length && t - lines[out[out.length - 1]!]!.t < within) continue;
    while (lines[lo]!.t < t - within) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < lines.length && lines[hi + 1]!.t <= t + within) hi++;
    const near = toks.slice(lo, hi + 1).flat();
    if (words.every((w) => has(near, w))) out.push(i);
  }
  return out;
}

/** Text as nodes with the searched-for words in <mark>. */
export function marked(text: string, words: string[]): DocumentFragment {
  const f = document.createDocumentFragment();
  const want = new Set(words);
  let last = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}'’]+/gu)) {
    if (!tokens(m[0]).some((w) => want.has(w))) continue;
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
