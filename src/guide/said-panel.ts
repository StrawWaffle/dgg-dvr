// SAID ON STREAM: what the search matched in the captions, the first tab of the search page
// (search-view.ts). One entry per recording, with the lines said; each line opens the player there,
// its search showing the same words. Recordings are Destiny's streams (OmniBased's YouTube uploads,
// and Kick's own copies while Kick keeps them), anythingelse's Kick recordings and what chat
// embedded (other Kick channels, YouTube videos); the IN buttons pick which. The page's filter row
// (kind, dates, order) comes in as options: a change makes the panel again, and said.ts keeps what
// it fetched and checked, so that's quick.
import { clip, firstMarked, hoursFor, loadIndex, marked, quote, search, verify, type Cat, type Moment, type SaidResult, type TapeInfo } from "../lib/said";
import { fmt } from "../lib/time";
import { kickWatchUrl, watchUrl } from "../lib/links";
import { store, stored } from "../ui/dom";
import type { VodRecord } from "../lib/types";

const FIRST_STREAMS = 4, MORE_STREAMS = 20, FIRST_LINES = 2, MORE_LINES = 10;
const LEAD = 2; // s before the line, so its first word isn't cut

export type Sort = "new" | "old" | "most";
export interface PanelOptions {
  query: string;
  vods: Map<string, VodRecord>;
  when: (start: number) => string; // a recording's date and start, as the overview shows them
  sort: Sort;
  range: { from: number | null; to: number | null }; // recordings started in [from, to)
  /** A breakdown kind picked: whether a moment of Destiny's (a stream, or Kick's copy) is in one. */
  kind: { name: string; has: (id: string, start: number, t: number) => boolean } | null;
  typing: boolean; // made while the box is typed in: wait for a pause before checking transcripts
  onCount: (streams: number, more: boolean) => void; // how many recordings said it (more: some not checked yet)
  onReady: () => void; // its first entries are drawn (or it has said why there are none)
}

/** What the IN buttons pick from, and which categories each covers. */
const SOURCES: [key: string, label: string, cats: Cat[]][] = [
  ["dy", "DESTINY · YOUTUBE", ["dy"]],
  ["dk", "DESTINY · KICK", ["dk"]],
  ["ae", "ANYTHINGELSE", ["ae"]],
  ["em", "OTHER EMBEDS", ["ek", "ey"]],
];

// A phrase or NEAR is checked against each recording's transcript (said.ts verify), a few at a time
// in the order shown; this many transcript hours are checked before it waits for MORE RECORDINGS.
const BUDGET = 48, AT_ONCE = 4;
const SETTLE = 250; // ms more the panel must stay on screen (typing paused) before transcripts are checked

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
  const box = document.createElement("div");
  box.className = "said";
  const note = document.createElement("p");
  note.className = "said-note"; note.setAttribute("role", "status");
  const list = document.createElement("ol");
  list.className = "said-list";
  const more = document.createElement("button");
  more.type = "button"; more.className = "said-more"; more.hidden = true;
  const about = document.createElement("p");
  about.className = "said-about";
  // Written once: a line that changes after it's shown counts as drawn again (largest paint).
  about.textContent = "From automatic captions (YouTube's, Kick's) and, for Kick recordings since 7 December, Whisper transcripts, so names are sometimes misheard. Not every stream has them. Click a line to play it.";
  const picker = document.createElement("div");
  picker.className = "said-in"; picker.setAttribute("role", "group"); picker.setAttribute("aria-label", "Search in");
  const inLabel = document.createElement("span");
  inLabel.className = "lbl"; inLabel.textContent = "IN";
  picker.append(inLabel);
  box.append(about, picker, note, list, more); // nothing below the list, so it grows without moving anything
  let total = 0;
  note.textContent = "SEARCHING…";

  let ready = false;
  const done = () => { if (!ready) { ready = true; o.onReady(); } };
  void Promise.all([search(o.query), loadIndex()]).then(([r, ix]) => {
    const warn = [...r.q.errors, ...r.tooMany.map((p) => `too many words start with ${p}`)].map((x) => x.toUpperCase());
    const left = r.common.length ? ` · LEFT OUT: ${r.common.join(" ").toUpperCase()}` : "";
    const tail = `${left}${warn.length ? ` · ${warn.join(" · ")}` : ""}`;
    if (!r.moments.length) {
      note.textContent = !r.q.pos ? (warn[0] ?? (r.q.neg.length ? "SAY WHAT TO FIND, NOT ONLY WHAT TO LEAVE OUT" : ""))
        : r.unknown.length ? `NEVER SAID: ${r.unknown.join(", ").toUpperCase()}${tail}`
        : r.everywhere ? `TOO COMMON: ADD A RARER WORD${tail}`
        : `NOT SAID TOGETHER${tail}`;
      picker.hidden = true;
      o.onCount(0, false); done(); return;
    }
    const catOf = new Map(ix.streams.map((s) => [s[0], s[3] ?? "dy"] as const));
    type Entry = { tape: Tape; ms: Moment[]; n: number; ok: boolean | null }; // n: moments the index found (MOST TIMES)
    const byTape = new Map<string, Entry>();
    for (const m of r.moments) {
      let e = byTape.get(m.id);
      if (!e) {
        const tape = tapeOf(m.id, catOf.get(m.id) ?? "dy", ix.tapes?.[m.id], o.vods.get(m.id), o.query);
        if (!tape) continue;
        byTape.set(m.id, (e = { tape, ms: [], n: 0, ok: r.check ? null : true }));
      }
      e.ms.push(m); e.n++;
    }
    // A breakdown kind picked: Destiny's moments in its chapters only; the others have no breakdown.
    // Dates picked: recordings started then.
    const kind = o.kind, { from, to } = o.range;
    const inKind = (e: Entry, ms: Moment[]) => !kind ? ms
      : e.tape.cat !== "dy" && e.tape.cat !== "dk" ? [] : ms.filter((m) => kind.has(e.tape.id, e.tape.start, m.t ?? m.minute * 60 + 30));
    const inRange = (e: Entry) => (from === null || e.tape.start >= from) && (to === null || e.tape.start < to);
    const all = [...byTape.values()].filter((e) => { if (!inRange(e)) return false; e.ms = inKind(e, e.ms); e.n = e.ms.length; return e.n > 0; });
    const only = kind ? ` · ${kind.name} ONLY` : "";
    // The IN buttons: which sources to show, remembered in this browser.
    const on = new Set(stored<string[]>("dvr:said-in", SOURCES.map((s) => s[0])));
    const sort = o.sort;
    const order = () => all.filter((e) => e.ok !== false && SOURCES.some(([k, , cats]) => on.has(k) && cats.includes(e.tape.cat)))
      .sort(sort === "old" ? (a, b) => a.tape.start - b.tape.start : sort === "most" ? (a, b) => b.n - a.n || b.tape.start - a.tape.start : (a, b) => b.tape.start - a.tape.start);
    let want = FIRST_STREAMS, spent = 0, gen = 0, running = false;
    const counts: HTMLSpanElement[] = [];
    // Draws the entries the viewer asked for, in order: never past one that isn't checked yet.
    const fill = () => {
      let i = 0;
      for (const e of order()) {
        if (e.ok === null || list.children.length >= want) break;
        if (++i > list.children.length) list.append(entry(e.tape, e.ms, r, o, list.children.length < FIRST_STREAMS));
      }
      const seq = order(), ok = seq.filter((e) => e.ok), todo = seq.filter((e) => e.ok === null).length;
      total = ok.length;
      const n = ok.reduce((s, e) => s + e.ms.length, 0);
      const times = n === 1 ? "ONCE" : `${n.toLocaleString("en")} TIMES`, recs = total === 1 ? "1 RECORDING" : `${total.toLocaleString("en")} RECORDINGS`;
      note.textContent = n ? `${times} IN ${recs}${only}${todo ? ` · ${todo.toLocaleString("en")} MORE TO CHECK` : ""}${tail}`
        : todo ? `CHECKING ${todo.toLocaleString("en")} RECORDINGS…${tail}`
        : all.some((e) => e.ok !== false) ? "NONE IN WHAT'S PICKED" : `NOT SAID ${r.check ? "THAT WAY" : "TOGETHER"}${only}${tail}`;
      o.onCount(total, todo > 0);
      SOURCES.forEach(([, , cats], k) => {
        const es = all.filter((e) => cats.includes(e.tape.cat)), yes = es.filter((e) => e.ok).length, maybe = es.some((e) => e.ok === null);
        counts[k]!.textContent = maybe ? `${yes}+` : String(yes);
        (counts[k]!.parentElement as HTMLButtonElement).disabled = !yes && !maybe && !on.has(SOURCES[k]![0]);
      });
      more.textContent = `MORE RECORDINGS (${(total - list.children.length).toLocaleString("en")}${todo ? "+" : ""})`;
      more.hidden = list.children.length >= total && !todo;
      if (list.children.length >= Math.min(want, FIRST_STREAMS) || !todo || !r.check) done();
    };
    // Checks recordings in the order shown, until those asked for are drawn, then a little further.
    const check = async () => {
      if (running) return;
      running = true;
      const g = gen;
      // Not while typing: each key makes a new panel, and this one may be gone by then.
      if (o.typing) await new Promise((r) => setTimeout(r, SETTLE));
      while (g === gen && box.isConnected) {
        const todo = order().filter((e) => e.ok === null);
        if (!todo.length || (list.children.length >= want && spent >= BUDGET)) break;
        const batch = todo.slice(0, AT_ONCE);
        spent += batch.reduce((s, e) => s + hoursFor(r, e.tape.id), 0);
        const found = await Promise.all(batch.map((e) => verify(r, e.tape.id).catch(() => null)));
        batch.forEach((e, i) => { const f = found[i]; if (f === null) return; const ms = inKind(e, f!); e.ok = ms.length > 0; if (e.ok) e.ms = ms; });
        if (found.every((f) => f === null)) break; // transcripts aren't loading: stop, MORE tries again
        fill();
      }
      running = false;
      if (g === gen) { fill(); done(); } else void check();
    };
    const draw = () => { gen++; list.textContent = ""; want = FIRST_STREAMS; fill(); if (r.check) void check(); };
    for (const [key, label] of SOURCES) {
      const b = document.createElement("button");
      b.type = "button"; b.setAttribute("aria-pressed", String(on.has(key)));
      b.append(label + " ");
      const c = document.createElement("span"); c.className = "c"; b.append(c); counts.push(c);
      b.onclick = () => {
        if (on.has(key)) on.delete(key); else on.add(key);
        b.setAttribute("aria-pressed", String(on.has(key)));
        store("dvr:said-in", [...on]);
        draw();
      };
      picker.append(b);
    }
    more.onclick = () => { want = list.children.length + MORE_STREAMS; spent = 0; fill(); if (r.check) void check(); };
    draw();
  }, () => { note.textContent = "TRANSCRIPTS DIDN'T LOAD"; done(); });
  return box;
}

// Lines are fetched at once for the first entries (on screen, and drawn whole so nothing moves under
// them), and for the rest (MORE RECORDINGS) when their entry comes into view.
const seen = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) { seen!.unobserve(e.target); fillers.get(e.target)?.(); }
}, { rootMargin: "200px" });
const fillers = new WeakMap<Element, () => void>();

const SOURCE_TAG: Record<Cat, string> = { dy: "YOUTUBE", dk: "KICK", ae: "KICK", ek: "KICK", ey: "YOUTUBE" };

function entry(tape: Tape, ms: Moment[], r: SaidResult, o: PanelOptions, now: boolean): HTMLLIElement {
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
    for (const m of ms.slice(shown, shown + count)) lines.append(line(tape, m, r));
    shown = Math.min(ms.length, shown + count);
    more.textContent = `${ms.length - shown} MORE IN THIS ONE`;
    if (shown >= ms.length) more.remove(); else if (!more.isConnected) li.append(more);
  };
  more.onclick = () => add(MORE_LINES);
  const fill = () => add(FIRST_LINES);
  if (seen && !now) { fillers.set(li, fill); seen.observe(li); } else fill();
  return li;
}

function line(tape: Tape, m: Moment, r: SaidResult): HTMLLIElement {
  const li = document.createElement("li");
  const a = document.createElement(tape.href ? "a" : "div");
  a.className = "said-row";
  const t = document.createElement("span"), x = document.createElement("span");
  t.className = "t"; x.className = "x";
  t.textContent = fmt(m.minute * 60); x.textContent = "…";
  if (tape.href) (a as HTMLAnchorElement).href = tape.href(m.t ?? m.minute * 60);
  a.append(t, x);
  li.append(a);
  void quote(m, r.words, r.prefixes).then((q) => {
    if (!q) { x.textContent = ""; return; }
    t.textContent = fmt(q.line.t);
    if (tape.href) (a as HTMLAnchorElement).href = tape.href(q.line.t);
    x.textContent = "";
    // The words found come early, so two lines on a phone show them: a line that says them late
    // starts a few words before them, without the line before it.
    const text = q.line.text, at = firstMarked(text, r.words, r.prefixes), cut = at > 36 ? text.lastIndexOf(" ", at - 28) : -1;
    if (cut < 0 && q.before) x.append(clip(q.before.text, 70, true) + " ");
    const mid = document.createElement("span");
    mid.className = "said-line";
    mid.append(marked(cut < 0 ? text : "…" + text.slice(cut + 1), r.words, r.prefixes));
    x.append(mid);
    if (q.after) x.append(" " + clip(q.after.text, 70, false));
  }, () => { x.textContent = ""; });
  return li;
}
