// The search box's syntax, as Filmot's (filmot.com), for what was said and for chapters and titles:
//   flat earth            both words, said within a minute or two of each other
//   "flat earth"          the exact phrase; "observed * decay" with any one word for each *
//   "vaccine efficacy"~5  the words within 5 words of each other, in any order
//   ukraine | russia      either; (stem cells) | "gene therapy" groups with ( )
//   nuance -ukraine       not in a recording that says ukraine anywhere (or a -"phrase")
//   carpet*               any word starting with it
//   a NEAR/10 b           a and b at most 10 words apart; a NOTNEAR/50 b: a without b that close
//   from:2025 to:2025-06  recordings started in those dates (a year, a month or a day, UTC)
// A handle typed as written also finds it said aloud (4thot: "forethought" too), and a quoted spoken
// form the handle (handles.ts).
// Case doesn't matter and punctuation is ignored, as tokens() splits words. Pure: said.ts runs a query
// over the index, matchLines() over a transcript's lines, and textMatcher() over a chapter or title.

import { HANDLE_OF, SPOKEN } from "./handles";

/** Words as the index has them. Same as tokens() in scripts/said.mjs. */
export function tokens(text: string): string[] {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’]/g, "").match(/[a-z0-9]+/g) || [];
}

export type Node =
  | { k: "word"; w: string; prefix: boolean }
  | { k: "phrase"; ws: (string | null)[]; slop: number } // null: any one word (*)
  | { k: "near"; a: Node; b: Node; n: number; not: boolean }
  | { k: "and" | "or"; xs: Node[] };

export interface Query {
  pos: Node | null;  // what must be said
  neg: Node[];       // what the recording mustn't say anywhere
  from: number | null; to: number | null; // unix seconds, a recording's start in [from, to)
  plain: boolean;    // only words (no quotes, operators or dates): the old substring match still fits titles
  errors: string[];
}

const MAX_NEAR = 500; // words, as Filmot
const LEX = /\s*(?:(-)?"([^"]*)"?(?:~(\d+))?|(\()|(\))|(\|)|(not)?near\/(\d+)|(from|to):(\S*)|(-)?([^\s"()|]+))/giy;

type Lexed =
  | { t: "(" | ")" | "|" }
  | { t: "near"; n: number; not: boolean }
  | { t: "term"; neg: boolean; node: Node | null };

/** A period's [start, end) in unix seconds: "2025", "2025-06" or "2025-06-15", UTC. */
function period(s: string): [number, number] | null {
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(s);
  if (!m) return null;
  const y = +m[1]!, mo = m[2] ? +m[2] - 1 : 0, d = m[3] ? +m[3] : 1;
  if (mo > 11 || d < 1 || d > 31) return null;
  const a = Date.UTC(y, mo, d) / 1000;
  const b = m[3] ? a + 86400 : m[2] ? Date.UTC(y, mo + 1, 1) / 1000 : Date.UTC(y + 1, 0, 1) / 1000;
  return [a, b];
}

function phrase(text: string, slop: number): Node | null {
  const ws: (string | null)[] = [];
  for (const piece of text.split(/\s+/)) {
    if (/^\*+$/.test(piece)) { for (let i = 0; i < piece.length; i++) ws.push(null); continue; }
    ws.push(...tokens(piece));
  }
  while (ws[0] === null) ws.shift();
  while (ws.length && ws[ws.length - 1] === null) ws.pop();
  if (!ws.length) return null;
  if (ws.length === 1) return { k: "word", w: ws[0]!, prefix: false };
  return { k: "phrase", ws, slop: Math.min(slop, MAX_NEAR) };
}

/** A handle also as it's said, and a spoken form also as the handle: either of them. */
function spoken(n: Node | null): Node | null {
  if (n?.k === "word" && !n.prefix && SPOKEN[n.w]) {
    return { k: "or", xs: [n, ...SPOKEN[n.w]!.map((f) => phrase(f, 0)).filter((x): x is Node => !!x)] };
  }
  if (n?.k === "phrase" && n.slop === 0 && n.ws.every(Boolean)) {
    const h = HANDLE_OF[n.ws.join(" ")];
    if (h) return { k: "or", xs: [n, { k: "word", w: h, prefix: false }] };
  }
  return n;
}

/** A query from what was typed. `partial`: the last bare word may be half typed, so it matches as a
 * prefix too (the player's search, as you type). */
export function parse(raw: string, partial = false): Query {
  const q: Query = { pos: null, neg: [], from: null, to: null, plain: true, errors: [] };
  const lexed: Lexed[] = [];
  LEX.lastIndex = 0;
  let m: RegExpExecArray | null, lastBare = -1;
  while (LEX.lastIndex < raw.length && (m = LEX.exec(raw))) {
    if (m[0].trim() === "") break;
    if (m[2] !== undefined) {
      q.plain = false;
      lexed.push({ t: "term", neg: !!m[1], node: spoken(phrase(m[2], m[3] ? +m[3] : 0)) }); // ~N: any order, N words between
    } else if (m[4] || m[5] || m[6]) { q.plain = false; lexed.push({ t: (m[4] || m[5] || m[6]) as "(" | ")" | "|" }); }
    else if (m[8]) { q.plain = false; lexed.push({ t: "near", n: Math.min(+m[8], MAX_NEAR), not: !!m[7] }); }
    else if (m[9]) {
      q.plain = false;
      const p = period(m[10]!);
      if (!p) q.errors.push(`${m[9].toLowerCase()}: takes a date like 2025, 2025-06 or 2025-06-15`);
      else if (m[9].toLowerCase() === "from") q.from = p[0]; else q.to = p[1];
    } else {
      const word = m[12]!, neg = !!m[11];
      if (neg) q.plain = false;
      const star = /^[^*]+\*$/.test(word), ts = tokens(word);
      let node: Node | null = null;
      if (star && ts.length === 1) {
        q.plain = false;
        if (ts[0]!.length < 2) q.errors.push(`${word}: give at least two letters before the *`);
        else node = { k: "word", w: ts[0]!, prefix: true };
      } else node = spoken(ts.length > 1 ? phrase(ts.join(" "), 0) : ts.length ? { k: "word", w: ts[0]!, prefix: false } : null);
      lexed.push({ t: "term", neg, node });
      if (!neg && node?.k === "word" && !node.prefix) lastBare = lexed.length - 1;
    }
  }
  if (partial && lastBare === lexed.length - 1 && lastBare >= 0 && !/\s$/.test(raw)) {
    const n = (lexed[lastBare] as { node: Node }).node as { k: "word"; w: string; prefix: boolean };
    if (n.w.length >= 3) n.prefix = true;
  }

  let i = 0;
  const peek = () => lexed[i];
  const unary = (): Node | null => {
    const x = lexed[i++]!;
    if (x.t === "(") {
      const inner = or();
      if (peek()?.t === ")") i++; else q.errors.push("a ( without its )");
      return inner;
    }
    if (x.t === "term") {
      if (x.neg) { if (x.node) q.neg.push(x.node); return null; }
      return x.node;
    }
    return null; // a stray ) | or NEAR is skipped
  };
  const near = (): Node | null => {
    let left = unary();
    while (peek()?.t === "near") {
      const op = lexed[i++] as { n: number; not: boolean };
      if (!peek() || peek()!.t === ")" || peek()!.t === "|") { q.errors.push(`${op.not ? "NOTNEAR" : "NEAR"}/${op.n} needs words on both sides`); break; }
      const right = unary();
      if (left && right) left = { k: "near", a: left, b: right, n: op.n, not: op.not };
      else left = left ?? right;
    }
    return left;
  };
  const and = (): Node | null => {
    const xs: Node[] = [];
    while (i < lexed.length && peek()!.t !== ")" && peek()!.t !== "|") { const n = near(); if (n) xs.push(n); }
    return xs.length > 1 ? { k: "and", xs } : xs[0] ?? null;
  };
  const or = (): Node | null => {
    const xs: Node[] = [];
    const first = and();
    if (first) xs.push(first);
    while (peek()?.t === "|") { i++; const n = and(); if (n) xs.push(n); }
    return xs.length > 1 ? { k: "or", xs } : xs[0] ?? null;
  };
  while (i < lexed.length) {
    const n = or();
    if (n) q.pos = q.pos ? { k: "and", xs: [...(q.pos.k === "and" ? q.pos.xs : [q.pos]), n] } : n;
    if (i < lexed.length) { if (peek()!.t === ")") q.errors.push("a ) without its ("); i++; }
  }
  return q;
}

/** Every node of a tree, the root first. */
export function* walk(n: Node | null): Generator<Node> {
  if (!n) return;
  yield n;
  if (n.k === "near") { yield* walk(n.a); yield* walk(n.b); }
  else if (n.k === "and" || n.k === "or") for (const x of n.xs) yield* walk(x);
}

/** Whether matching needs the words' order (phrases, NEAR): the index knows only their minutes. */
export const needsText = (n: Node | null) => [...walk(n)].some((x) => x.k === "phrase" || x.k === "near");

/** The words to highlight: those searched for, and the beginnings of the prefix ones. */
export function marks(q: Query): { words: string[]; prefixes: string[] } {
  const words = new Set<string>(), prefixes = new Set<string>();
  for (const n of walk(q.pos)) {
    if (n.k === "word") (n.prefix ? prefixes : words).add(n.w);
    else if (n.k === "phrase") for (const w of n.ws) if (w) words.add(w);
  }
  return { words: [...words], prefixes: [...prefixes] };
}

// ---------- matching text ----------

export interface Line { t: number; text: string }
/** A transcript's words in order, each with its line's time. */
export interface Words { w: string[]; t: number[]; line: number[]; at: Map<string, number[]> }
interface Span { s: number; e: number } // first and last word

const lineWords = new WeakMap<Line, string[]>(); // a line's tokens, kept while its hour is cached

export function wordsOf(lines: Line[]): Words {
  const out: Words = { w: [], t: [], line: [], at: new Map() };
  lines.forEach((l, i) => {
    let ws = lineWords.get(l);
    if (!ws) lineWords.set(l, (ws = tokens(l.text)));
    for (const w of ws) {
      let a = out.at.get(w);
      if (!a) out.at.set(w, (a = []));
      a.push(out.w.length);
      out.w.push(w); out.t.push(l.t); out.line.push(i);
    }
  });
  return out;
}

function positions(ws: Words, w: string, prefix: boolean): number[] {
  if (!prefix) return ws.at.get(w) ?? [];
  const out: number[] = [];
  for (const [k, a] of ws.at) if (k.startsWith(w)) out.push(...a);
  return out.sort((a, b) => a - b);
}

/** The first index in a rising list at or above x. */
function lower(a: number[], x: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid]! < x) lo = mid + 1; else hi = mid; }
  return lo;
}

const gap = (a: Span, b: Span) => b.s > a.e ? b.s - a.e - 1 : a.s > b.e ? a.s - b.e - 1 : 0;

/** Where a node matches, in order. `within`: seconds apart that words searched together may be. */
export function spans(n: Node, ws: Words, within: number): Span[] {
  switch (n.k) {
    case "word": return positions(ws, n.w, n.prefix).map((p) => ({ s: p, e: p }));
    case "phrase": {
      const j0 = n.ws.findIndex((w) => w !== null), len = n.ws.length;
      const firsts = positions(ws, n.ws[j0]!, false);
      if (!n.slop) {
        const out: Span[] = [];
        for (const p of firsts) {
          const s = p - j0;
          if (s < 0 || s + len > ws.w.length) continue;
          if (n.ws.every((w, j) => w === null || ws.w[s + j] === w)) out.push({ s, e: s + len - 1 });
        }
        return out;
      }
      // Any order, every word within len + slop words of the others (each the nearest to the rarest's).
      const want = [...new Set(n.ws.filter((w): w is string => w !== null))];
      const lists = want.map((w) => positions(ws, w, false)).sort((a, b) => a.length - b.length);
      const reach = len + n.slop - 1, out: Span[] = [];
      for (const p of lists[0]!) {
        let s = p, e = p, ok = true;
        for (const l of lists.slice(1)) {
          const k = lower(l, p - reach);
          let best = -1;
          for (let x = k; x < l.length && l[x]! <= p + reach; x++) if (best < 0 || Math.abs(l[x]! - p) < Math.abs(best - p)) best = l[x]!;
          if (best < 0) { ok = false; break; }
          s = Math.min(s, best); e = Math.max(e, best);
        }
        if (ok && e - s <= reach) out.push({ s, e });
      }
      return out.sort((a, b) => a.s - b.s);
    }
    case "near": {
      const as = spans(n.a, ws, within), bs = spans(n.b, ws, within), starts = bs.map((b) => b.s), out: Span[] = [];
      for (const a of as) {
        let hit: Span | null = null;
        for (let x = lower(starts, a.s - n.n - 64); x < bs.length && bs[x]!.s <= a.e + n.n + 1; x++) {
          if (gap(a, bs[x]!) <= n.n) { hit = bs[x]!; break; }
        }
        if (n.not ? !hit : hit) out.push(n.not || !hit ? a : { s: Math.min(a.s, hit.s), e: Math.max(a.e, hit.e) });
      }
      return out;
    }
    case "or": {
      const out = n.xs.flatMap((x) => spans(x, ws, within)).sort((a, b) => a.s - b.s || a.e - b.e);
      return out.filter((x, i) => !i || x.s !== out[i - 1]!.s || x.e !== out[i - 1]!.e);
    }
    case "and": {
      const all = n.xs.map((x) => spans(x, ws, within)).sort((a, b) => a.length - b.length);
      const [first, ...rest] = all;
      const times = rest.map((l) => l.map((x) => ws.t[x.s]!));
      return first!.filter((a) => {
        const t = ws.t[a.s]!;
        return times.every((l) => { const k = lower(l, t - within); return k < l.length && l[k]! <= t + within; });
      });
    }
  }
}

/** Whether a recording says one of the things excluded. */
export const excluded = (q: Query, ws: Words) => q.neg.some((n) => spans(n, ws, Infinity).length > 0);

/** Lines (sorted by time) where the query matches; one less than `within` s after the last one is the
 * same moment. None if the recording says something excluded. */
export function matchLines(lines: Line[], q: Query, within = 120): number[] {
  if (!q.pos) return [];
  const ws = wordsOf(lines);
  if (excluded(q, ws)) return [];
  const out: number[] = [];
  const hit = [...new Set(spans(q.pos, ws, within).map((x) => ws.line[x.s]!))].sort((a, b) => a - b);
  for (const i of hit) if (!out.length || lines[i]!.t - lines[out[out.length - 1]!]!.t >= within) out.push(i);
  return out;
}

/** Words every match must contain (a quick no before the full test). */
function required(n: Node | null): string[] {
  if (!n) return [];
  switch (n.k) {
    case "word": return n.prefix ? [] : [n.w];
    case "phrase": return n.ws.filter((w): w is string => !!w);
    case "near": return n.not ? required(n.a) : [...required(n.a), ...required(n.b)];
    case "and": return n.xs.flatMap(required);
    case "or": return [];
  }
}

// Chapter names and titles split into words, kept across searches: there are 30,000+ of them, and
// splitting them all again on every key typed made typing lag.
const textWords = new Map<string, Words>();

/** A test for chapter names and titles (lower case): the query's words anywhere in it, as said. A
 * plain query keeps matching any text that contains it, so a half-typed word still matches. */
export function textMatcher(raw: string): (low: string) => boolean {
  const q = parse(raw);
  if (q.plain) { const s = raw.trim().toLowerCase(); return (low) => low.includes(s); }
  const memo = new Map<string, boolean>(), need = required(q.pos);
  return (low) => {
    let r = memo.get(low);
    if (r === undefined) {
      // A word that isn't even in the text, letter for letter: no (most texts; splitting them all into
      // words was the slow part). Accents and apostrophes can hide a word that way, so not for those.
      if (need.length && !/[^\x20-\x7e]|'/.test(low) && !need.every((w) => low.includes(w))) { memo.set(low, false); return false; }
      let ws = textWords.get(low);
      if (!ws) textWords.set(low, (ws = wordsOf([{ t: 0, text: low }])));
      if (!need.every((w) => ws!.at.has(w))) { memo.set(low, false); return false; }
      r = !!q.pos && spans(q.pos, ws, Infinity).length > 0 && !excluded(q, ws);
      memo.set(low, r);
    }
    return r;
  };
}
