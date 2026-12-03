// Emotes and flairs as they were: the archive's history of destiny.gg's emotes.css, flairs.css
// and flairs.json, every version with the time it held, and when each word was an emote
// (scripts/emote_history.py mirrors it into data/emote-history/). A word is an emote only if it
// was one when the line was sent, so a removed emote typed later is plain text, as chat showed
// it. Before the history starts: its first versions.

export const HIST = "data/emote-history/";

/** data/emote-history/index.json */
export interface HistoryIndex {
  files: Record<string, { from: string; until?: string | null; file: string }[]>;
}
/** data/emote-history/emote-names.json: {NAME: [[from, until | null], ...]} */
export type HistoryNames = Record<string, [string, string | null][]>;

export interface Version { from: number; file: string }

const unixOf = (iso: string | null | undefined) => (iso ? Date.parse(iso) / 1000 : Infinity);

export class EmoteHistory {
  files: Record<string, Version[]> = {};
  names = new Map<string, [number, number][]>();
  /** When the first emote was known: earlier lines are read as of then. */
  first = Infinity;
  private re: RegExp | null = null;

  constructor(index: HistoryIndex, names: HistoryNames) {
    for (const [key, list] of Object.entries(index.files)) {
      this.files[key] = list.map((v) => ({ from: unixOf(v.from), file: v.file })).sort((a, b) => a.from - b.from);
    }
    for (const [name, spans] of Object.entries(names)) {
      const list = spans.map(([a, b]) => [unixOf(a), unixOf(b)] as [number, number]);
      for (const [a] of list) this.first = Math.min(this.first, a);
      this.names.set(name, list);
    }
    const words = [...this.names.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    // A word with modifiers (NAME:wide:rustle) is still that emote.
    this.re = words.length ? new RegExp(`^(${words.join("|")})(?::\\w+)*$`) : null;
  }

  /** The version of a file that held at ts (the first one, before any). */
  inForce(key: string, ts: number): Version | null {
    const list = this.files[key] || [];
    let pick = list[0] || null;
    for (const v of list) if (v.from <= ts) pick = v;
    return pick;
  }

  /** The emote a chat word shows at ts, or null: the name has to have been an emote then. */
  emoteAt(word: string, ts: number): string | null {
    const m = this.re?.exec(word);
    if (!m) return null;
    const t = Math.max(ts, this.first);
    return this.names.get(m[1]!)!.some(([a, b]) => a <= t && t < b) ? m[1]! : null;
  }

  /** The span around ts in which none of these files changes: [since, until). */
  span(keys: string[], ts: number): [number, number] {
    let since = -Infinity, until = Infinity;
    for (const k of keys) {
      for (const v of this.files[k] || []) {
        if (v.from <= ts) since = Math.max(since, v.from);
        else { until = Math.min(until, v.from); break; }
      }
    }
    return [since, until];
  }
}
