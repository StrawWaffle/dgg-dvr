// SAID ON STREAM: what the search box's words matched in the captions, above the chapter and
// title matches. One entry per recording, newest first, with the lines said; each line opens the
// player there, its search showing the same words. Recordings are Destiny's streams (OmniBased's
// YouTube uploads, and Kick's own copies while Kick keeps them), anythingelse's Kick recordings and
// what chat embedded (other Kick channels, YouTube videos); buttons pick which. Loaded only once
// someone searches (guide.ts imports it then), so the overview's first draw doesn't carry it.
import { clip, loadIndex, marked, quote, search, type Cat, type Moment, type TapeInfo } from "../lib/said";
import { fmt } from "../lib/time";
import { kickWatchUrl, watchUrl } from "../lib/links";
import { store, stored } from "../ui/dom";
import type { VodRecord } from "../lib/types";

const FIRST_STREAMS = 4, MORE_STREAMS = 20, FIRST_LINES = 2, MORE_LINES = 10;
const LEAD = 2; // s before the line, so its first word isn't cut

export interface PanelOptions {
  query: string;
  vods: Map<string, VodRecord>;
  when: (start: number) => string; // a recording's date and start, as the overview shows them
  folded: boolean;
  onFold: (folded: boolean) => void;
  total: number; // streams on the site, for how many have transcripts
  onCount: (streams: number) => void; // how many recordings said it, for the count beside the box
  onReady: () => void; // its first entries are drawn (or it has said why there are none)
}

/** What the buttons pick from, and which categories each covers. */
const SOURCES: [key: string, label: string, cats: Cat[]][] = [
  ["dy", "DESTINY · YOUTUBE", ["dy"]],
  ["dk", "DESTINY · KICK", ["dk"]],
  ["ae", "ANYTHINGELSE", ["ae"]],
  ["em", "OTHER EMBEDS", ["ek", "ey"]],
];

/** A recording a result is in, however it plays. */
interface Tape {
  id: string; cat: Cat; start: number; title: string; channel: string;
  pic: string | null;              // a thumbnail, or none (Kick's): the channel's name stands in
  href: ((t: number) => string) | null; // null: Kick has deleted it
  gone: string | null;             // why it can't play
}

export const saidUrl = (id: string, t: number, query: string) => `${watchUrl(id, Math.max(0, t - LEAD))}&said=${encodeURIComponent(query)}`;
const said = (query: string) => `&said=${encodeURIComponent(query)}`;
const shortDate = (u: number) => new Date(u * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).toUpperCase();

function tapeOf(id: string, cat: Cat, info: TapeInfo | undefined, v: VodRecord | undefined, query: string): Tape | null {
  if (v) return { id, cat, start: v.start, title: v.title, channel: "destiny", pic: `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`, href: (t) => saidUrl(id, t, query), gone: null };
  if (!info) return null;
  if (cat === "ey") return {
    id, cat, start: info.start, title: info.title, channel: info.ch, pic: `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`,
    href: (t) => `${watchUrl(id, Math.max(0, t - LEAD))}&start=${info.start}${said(query)}`, gone: null,
  };
  const deleted = !info.src || (info.exp ?? Infinity) * 1000 < Date.now();
  return {
    id, cat, start: info.start, title: info.title, channel: info.ch, pic: null,
    href: deleted ? null : (t) => kickWatchUrl({ src: info.src!, start: info.start, title: info.title, exp: info.exp ?? null }, Math.max(0, t - LEAD)) + said(query),
    gone: deleted ? `KICK DELETED IT${info.exp ? ` ON ${shortDate(info.exp)}` : ""}` : null,
  };
}

/** The panel, at once (SEARCHING…); its entries come when the search answers. */
export function saidPanel(o: PanelOptions): HTMLElement {
  const box = document.createElement("section");
  box.className = "said";
  box.setAttribute("aria-label", "Said on stream");
  const head = document.createElement("div"), fold = document.createElement("button"), note = document.createElement("span");
  head.className = "month shelf"; fold.type = "button"; note.className = "said-note";
  const list = document.createElement("ol");
  list.className = "said-list"; list.id = "said-list";
  fold.setAttribute("aria-controls", list.id);
  head.append(fold, note);
  const more = document.createElement("button");
  more.type = "button"; more.className = "said-more"; more.hidden = true;
  const about = document.createElement("p");
  about.className = "said-about";
  // Written once: a line that changes after it's shown counts as drawn again (largest paint).
  about.textContent = "From automatic captions (YouTube's, and Kick's own on its recordings), so names are often misheard. Not every stream has them. Click a line to play it.";
  const picker = document.createElement("div");
  picker.className = "said-in"; picker.setAttribute("role", "group"); picker.setAttribute("aria-label", "Search in");
  box.append(head, about, picker, list, more);
  let folded = o.folded, total = 0;
  const show = () => {
    fold.textContent = `${folded ? "▸" : "▾"} SAID ON STREAM`;
    fold.setAttribute("aria-expanded", String(!folded)); fold.title = folded ? "Show" : "Hide";
    list.hidden = folded; about.hidden = folded; picker.hidden = folded;
    more.hidden = folded || list.children.length >= total;
  };
  fold.onclick = () => { folded = !folded; o.onFold(folded); show(); };
  note.textContent = "SEARCHING…";
  show();

  void Promise.all([search(o.query), loadIndex()]).then(([r, ix]) => {
    if (r.unknown.length) { note.textContent = `NEVER SAID: ${r.unknown.join(", ").toUpperCase()}`; o.onCount(0); o.onReady(); return; }
    if (!r.words.length) { note.textContent = r.common.length ? "TOO COMMON: ADD A RARER WORD" : ""; o.onReady(); return; }
    const catOf = new Map(ix.streams.map((s) => [s[0], s[3] ?? "dy"] as const));
    const byTape = new Map<string, { tape: Tape; ms: Moment[] }>();
    for (const m of r.moments) {
      let e = byTape.get(m.id);
      if (!e) {
        const tape = tapeOf(m.id, catOf.get(m.id) ?? "dy", ix.tapes?.[m.id], o.vods.get(m.id), o.query);
        if (!tape) continue;
        byTape.set(m.id, (e = { tape, ms: [] }));
      }
      e.ms.push(m);
    }
    const all = [...byTape.values()];
    // The buttons: which sources to show, remembered in this browser; each counts its recordings.
    const on = new Set(stored<string[]>("dvr:said-in", SOURCES.map((s) => s[0])));
    const shown = () => all.filter((e) => SOURCES.some(([k, , cats]) => on.has(k) && cats.includes(e.tape.cat)));
    let streams = shown();
    const draw = () => {
      streams = shown();
      total = streams.length;
      o.onCount(total);
      const n = streams.reduce((s, e) => s + e.ms.length, 0);
      const times = n === 1 ? "ONCE" : `${n.toLocaleString("en")} TIMES`, recs = total === 1 ? "1 RECORDING" : `${total.toLocaleString("en")} RECORDINGS`;
      note.textContent = n ? `${times} IN ${recs}${r.common.length ? ` · LEFT OUT: ${r.common.join(" ").toUpperCase()}` : ""}`
        : all.length ? "NONE IN WHAT'S PICKED" : "NOT SAID TOGETHER";
      list.textContent = "";
      add(FIRST_STREAMS);
    };
    const add = (count: number) => {
      const first = !list.children.length;
      for (const e of streams.slice(list.children.length, list.children.length + count)) list.append(entry(e.tape, e.ms, r.words, o, first));
      more.textContent = `MORE RECORDINGS (${total - list.children.length})`;
      show();
    };
    for (const [key, label, cats] of SOURCES) {
      const count = all.filter((e) => cats.includes(e.tape.cat)).length;
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("aria-pressed", String(on.has(key)));
      b.append(label + " ");
      const c = document.createElement("span"); c.className = "c"; c.textContent = String(count); b.append(c);
      b.disabled = !count && !on.has(key);
      b.onclick = () => {
        if (on.has(key)) on.delete(key); else on.add(key);
        b.setAttribute("aria-pressed", String(on.has(key)));
        store("dvr:said-in", [...on]);
        draw();
      };
      picker.append(b);
    }
    more.onclick = () => add(MORE_STREAMS);
    draw();
    o.onReady();
  }, () => { note.textContent = "TRANSCRIPTS DIDN'T LOAD"; o.onReady(); });
  return box;
}

// Lines are fetched at once for the first entries (on screen, and drawn whole so nothing moves under
// them), and for the rest (MORE RECORDINGS) when their entry comes into view.
const seen = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) { seen!.unobserve(e.target); fillers.get(e.target)?.(); }
}, { rootMargin: "200px" });
const fillers = new WeakMap<Element, () => void>();

const SOURCE_TAG: Record<Cat, string> = { dy: "YOUTUBE", dk: "KICK", ae: "KICK", ek: "KICK", ey: "YOUTUBE" };

function entry(tape: Tape, ms: Moment[], words: string[], o: PanelOptions, now: boolean): HTMLLIElement {
  const li = document.createElement("li");
  const a = document.createElement(tape.href ? "a" : "div");
  a.className = "said-head";
  if (tape.href) (a as HTMLAnchorElement).href = tape.href(ms[0]!.minute * 60);
  a.innerHTML = (tape.pic ? `<img alt="" loading="lazy" width="96" height="54" src="${tape.pic}">` : `<span class="said-pic"></span>`)
    + `<span class="d"></span><span class="ti"></span><span class="n"></span>`;
  if (!tape.pic) a.querySelector(".said-pic")!.textContent = tape.channel;
  a.querySelector(".d")!.textContent = `${o.when(tape.start)} · ${tape.channel === "destiny" ? "" : tape.channel.toUpperCase() + " · "}${SOURCE_TAG[tape.cat]}`;
  a.querySelector(".ti")!.textContent = tape.title;
  a.querySelector(".n")!.textContent = tape.gone ?? (ms.length === 1 ? "ONCE" : `${ms.length} TIMES`);
  if (tape.gone) a.classList.add("gone");
  const lines = document.createElement("ol");
  lines.className = "said-lines";
  li.append(a, lines);
  let shown = 0;
  const more = document.createElement("button");
  more.type = "button"; more.className = "said-more";
  const add = (count: number) => {
    for (const m of ms.slice(shown, shown + count)) lines.append(line(tape, m, words));
    shown = Math.min(ms.length, shown + count);
    more.textContent = `${ms.length - shown} MORE IN THIS ONE`;
    if (shown >= ms.length) more.remove(); else if (!more.isConnected) li.append(more);
  };
  more.onclick = () => add(MORE_LINES);
  const fill = () => add(FIRST_LINES);
  if (seen && !now) { fillers.set(li, fill); seen.observe(li); } else fill();
  return li;
}

function line(tape: Tape, m: Moment, words: string[]): HTMLLIElement {
  const li = document.createElement("li");
  const a = document.createElement(tape.href ? "a" : "div");
  a.className = "said-row";
  const t = document.createElement("span"), x = document.createElement("span");
  t.className = "t"; x.className = "x";
  t.textContent = fmt(m.minute * 60); x.textContent = "…";
  if (tape.href) (a as HTMLAnchorElement).href = tape.href(m.minute * 60);
  a.append(t, x);
  li.append(a);
  void quote(m, words).then((q) => {
    if (!q) { x.textContent = ""; return; }
    t.textContent = fmt(q.line.t);
    if (tape.href) (a as HTMLAnchorElement).href = tape.href(q.line.t);
    x.textContent = "";
    if (q.before) x.append(clip(q.before.text, 70, true) + " ");
    const mid = document.createElement("span");
    mid.className = "said-line";
    mid.append(marked(q.line.text, words));
    x.append(mid);
    if (q.after) x.append(" " + clip(q.after.text, 70, false));
  }, () => { x.textContent = ""; });
  return li;
}
