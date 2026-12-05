// SAID ON STREAM: what the search box's words matched in the streams' captions, above the
// chapter and title matches. One entry per stream, newest first, with the lines said; each line
// opens the player there, its search showing the same words. Loaded only once someone searches
// (guide.ts imports it then), so the overview's first draw doesn't carry it.
import { clip, marked, quote, search, type Moment } from "../lib/said";
import { fmt } from "../lib/time";
import { watchUrl } from "../lib/links";
import type { VodRecord } from "../lib/types";

const FIRST_STREAMS = 4, MORE_STREAMS = 20, FIRST_LINES = 2, MORE_LINES = 10;
const LEAD = 2; // s before the line, so its first word isn't cut

export interface PanelOptions {
  query: string;
  vods: Map<string, VodRecord>;
  when: (v: VodRecord) => string; // the stream's date and start, as the overview shows them
  folded: boolean;
  onFold: (folded: boolean) => void;
  total: number; // streams on the site, for how many have transcripts
  onCount: (streams: number) => void; // how many streams said it, for the count beside the box
  onReady: () => void; // its first entries are drawn (or it has said why there are none)
}

export const saidUrl = (id: string, t: number, query: string) => `${watchUrl(id, Math.max(0, t - LEAD))}&said=${encodeURIComponent(query)}`;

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
  about.textContent = "From YouTube's automatic captions, so names are often misheard. Not every stream has them. Click a line to play it.";
  box.append(head, about, list, more);
  let folded = o.folded, total = 0;
  const show = () => {
    fold.textContent = `${folded ? "▸" : "▾"} SAID ON STREAM`;
    fold.setAttribute("aria-expanded", String(!folded)); fold.title = folded ? "Show" : "Hide";
    list.hidden = folded; about.hidden = folded;
    more.hidden = folded || list.children.length >= total;
  };
  fold.onclick = () => { folded = !folded; o.onFold(folded); show(); };
  note.textContent = "SEARCHING…";
  show();

  void search(o.query).then((r) => {
    if (r.unknown.length) { note.textContent = `NEVER SAID: ${r.unknown.join(", ").toUpperCase()}`; o.onCount(0); o.onReady(); return; }
    if (!r.words.length) { note.textContent = r.common.length ? "TOO COMMON: ADD A RARER WORD" : ""; o.onReady(); return; }
    const byStream = new Map<string, Moment[]>();
    for (const m of r.moments) if (o.vods.has(m.id)) { if (!byStream.has(m.id)) byStream.set(m.id, []); byStream.get(m.id)!.push(m); }
    const streams = [...byStream.entries()];
    total = streams.length;
    o.onCount(total);
    const n = streams.reduce((s, [, ms]) => s + ms.length, 0);
    note.textContent = n ? `${n.toLocaleString("en")} TIMES IN ${total.toLocaleString("en")} STREAMS${r.common.length ? ` · LEFT OUT: ${r.common.join(" ").toUpperCase()}` : ""}` : "NOT SAID TOGETHER";
    const add = (count: number) => {
      const first = !list.children.length;
      for (const [id, ms] of streams.slice(list.children.length, list.children.length + count)) list.append(entry(o.vods.get(id)!, ms, r.words, o, first));
      more.textContent = `MORE STREAMS (${total - list.children.length})`;
      show();
    };
    more.onclick = () => add(MORE_STREAMS);
    add(FIRST_STREAMS);
    o.onReady();
  }, () => { note.textContent = "TRANSCRIPTS DIDN'T LOAD"; o.onReady(); });
  return box;
}

// Lines are fetched at once for the first entries (on screen, and drawn whole so nothing moves under
// them), and for the rest (MORE STREAMS) when their entry comes into view.
const seen = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) { seen!.unobserve(e.target); fillers.get(e.target)?.(); }
}, { rootMargin: "200px" });
const fillers = new WeakMap<Element, () => void>();

function entry(v: VodRecord, ms: Moment[], words: string[], o: PanelOptions, now: boolean): HTMLLIElement {
  const li = document.createElement("li");
  const a = document.createElement("a");
  a.className = "said-head"; a.href = saidUrl(v.id, ms[0]!.minute * 60, o.query);
  a.innerHTML = `<img alt="" loading="lazy" width="96" height="54" src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg"><span class="d"></span><span class="ti"></span><span class="n"></span>`;
  a.querySelector(".d")!.textContent = o.when(v);
  a.querySelector(".ti")!.textContent = v.title;
  a.querySelector(".n")!.textContent = ms.length === 1 ? "ONCE" : `${ms.length} TIMES`;
  const lines = document.createElement("ol");
  lines.className = "said-lines";
  li.append(a, lines);
  let shown = 0;
  const more = document.createElement("button");
  more.type = "button"; more.className = "said-more";
  const add = (count: number) => {
    for (const m of ms.slice(shown, shown + count)) lines.append(line(v, m, words, o.query));
    shown = Math.min(ms.length, shown + count);
    more.textContent = `${ms.length - shown} MORE IN THIS STREAM`;
    if (shown >= ms.length) more.remove(); else if (!more.isConnected) li.append(more);
  };
  more.onclick = () => add(MORE_LINES);
  const fill = () => add(FIRST_LINES);
  if (seen && !now) { fillers.set(li, fill); seen.observe(li); } else fill();
  return li;
}

function line(v: VodRecord, m: Moment, words: string[], query: string): HTMLLIElement {
  const li = document.createElement("li");
  const a = document.createElement("a");
  const t = document.createElement("span"), x = document.createElement("span");
  t.className = "t"; x.className = "x";
  t.textContent = fmt(m.minute * 60); x.textContent = "…";
  a.href = saidUrl(v.id, m.minute * 60, query);
  a.append(t, x);
  li.append(a);
  void quote(m, words).then((q) => {
    if (!q) { x.textContent = ""; return; }
    t.textContent = fmt(q.line.t);
    a.href = saidUrl(v.id, q.line.t, query);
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
