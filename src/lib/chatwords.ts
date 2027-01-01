// Writing in a room's chat the way destiny.gg's does it: which names and emotes are suggested, in what
// order, and what Tab and the arrow keys do. The page's side is player/roominput.ts. The rules are those
// of destinygg/chat-gui (autocomplete.js, history.js), written anew.

export interface Word { text: string; emote: boolean; weight: number }
interface Search { orig: string; start: number; word: string; before: string; people: boolean }

const MOST = 20, CALLERS = 10;
const low = (s: string) => s.toLowerCase();
/** The word the caret is in. One that starts with @ or > looks for people only; that sign stays. */
function wordAt(text: string, caret: number): Search {
  let start = 0;
  for (let i = caret; i > 0; i--) if (/\s/.test(text[i - 1]!)) { start = i; break; }
  const people = start < caret && /[@>]/.test(text[start]!);
  if (people) start++;
  const before = text.slice(start, caret);
  return { orig: text, start, before, word: before + /^\S*/.exec(text.slice(caret))![0], people };
}

export class Suggest {
  results: Word[] = [];
  picked = -1;
  private words = new Map<string, Word>();
  private at: Search | null = null;
  private callers: string[] = []; // who said your name, the latest first

  /** A name or emote, or the same one used again. A name that is also an emote stays the emote. */
  add(text: string, emote: boolean, weight = 1): void {
    const w = this.words.get(text);
    if (!w) this.words.set(text, { text, emote, weight });
    else if (!w.emote) w.weight = Math.max(w.weight, weight);
  }
  /** The people there now, and only them. */
  people(names: string[], now: number): void {
    for (const w of [...this.words.values()]) if (!w.emote && !names.includes(w.text)) this.words.delete(w.text);
    for (const n of names) if (!this.words.has(n)) this.add(n, false, now);
  }
  calledBy(name: string): void { this.callers = [name, ...this.callers.filter((c) => c !== name)].slice(0, CALLERS); }

  get open(): boolean { return this.results.length > 0; }
  /** What was typed changed (or the caret moved). typed: a character came in, so the word being exact picks it. */
  search(text: string, caret: number, { shift = false, typed = false } = {}): void {
    this.at = wordAt(text, caret);
    this.find(shift);
    if (typed && this.results[0]?.text === this.at.word) this.picked = 0;
  }
  /** Shift held: people only. */
  shift(held: boolean): void { if (this.at) this.find(held); }
  private find(shift: boolean): void {
    const { word, before, people } = this.at!;
    this.picked = -1;
    this.results = !word ? [] : [...this.words.values()]
      .filter((w) => low(w.text[0]!) === low(word[0]!) && low(w.text).startsWith(low(before)) && !(w.emote && (people || shift)))
      .sort((a, b) => +b.emote - +a.emote || b.weight - a.weight || low(a.text).localeCompare(low(b.text)))
      .slice(0, MOST);
  }
  /** Tab with nothing typed there: the people who said your name. */
  callersAt(text: string, caret: number): void {
    if (!this.callers.length || !(text === "" || /\s/.test(text[caret - 1] ?? "") || (text === ">" && caret === 1))) return;
    this.at = wordAt(text, caret); this.picked = -1;
    this.results = this.callers.map((c) => ({ text: c, emote: false, weight: 0 }));
  }
  /** Tab: the next one, round and round. */
  next(): { text: string; caret: number } | null { return this.pick(this.picked >= this.results.length - 1 ? 0 : this.picked + 1); }
  /** That one put in place of the word, with a space after it. */
  pick(i: number): { text: string; caret: number } | null {
    const w = this.results[i], at = this.at;
    if (!w || !at) return null;
    this.picked = i;
    const after = at.orig.slice(at.start + at.word.length);
    return { text: at.orig.slice(0, at.start) + w.text + (after.startsWith(" ") ? after : ` ${after}`), caret: at.start + w.text.length + 1 };
  }
  /** Typing on after a pick keeps it: it comes first from now on. */
  keep(now: number): void { const w = this.results[this.picked]; if (w) w.weight = now; }
  close(): void { this.at = null; this.results = []; this.picked = -1; }
}

/** What was sent before, with the up and down arrows; what was being typed comes back at the end. */
export class Sent {
  private i = -1;
  private typed = "";
  list: string[];
  constructor(list: string[] = []) { this.list = list.slice(-20); }
  add(text: string): void { this.i = -1; if (this.list.at(-1) !== text) this.list = [...this.list, text].slice(-20); }
  /** Another key was pressed. */
  stop(): void { this.i = -1; }
  up(now: string): string | null {
    if (this.i < 0) { if (!this.list.length) return null; this.typed = now; this.i = this.list.length; }
    if (this.i > 0) this.i--;
    return this.list[this.i]!;
  }
  down(): string | null {
    if (this.i < 0) return null;
    if (++this.i >= this.list.length) { this.i = -1; return this.typed; }
    return this.list[this.i]!;
  }
}

/** Whether a message says this name, as a word of its own. */
export function says(text: string, name: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "iu").test(text);
}
