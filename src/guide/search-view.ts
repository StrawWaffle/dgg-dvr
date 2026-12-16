// The search page: what the overview becomes while the box has words in it (guide.ts shows and hides
// it; the overview stays underneath as it was, so BACK returns to it). One row of filters that
// apply to both tabs (the breakdown kind, dates, order), then two tabs: SAID ON STREAM (the captions,
// said-panel.ts) and CHAPTERS & TITLES (Destiny's streams by chapter name or title, each matching
// chapter a link to its start, and anythingelse's Kick recordings by title). The address carries it
// all (&q=, &tab=, &kind=, &when=), so a search can be linked. Loaded only once someone searches.
// SAID ON STREAM only for the visitors ../lib/access.ts lets search it; everyone else gets the
// chapters alone (the tab stays hidden and nothing of the transcripts is fetched).
import { KINDS } from "../lib/kinds";
import { parse, textMatcher } from "../lib/query";
import { marks } from "../lib/query";
import { marked } from "../lib/said";
import { fmt } from "../lib/time";
import { kickWatchUrl, watchUrl } from "../lib/links";
import { $, store, stored } from "../ui/dom";
import { saidSearch } from "../lib/access";
import type { KickRecord, VodRecord } from "../lib/types";
import { saidPanel, type Sort } from "./said-panel";
import { joinedTime, streamEnd } from "../lib/sync";

export interface Seg { a: number; e: number; kind: number; text: string; low?: string }
export interface SearchCtx {
  vods: () => VodRecord[];               // newest first, with their chapters once the full list came
  kick: () => KickRecord[];
  segments: (v: VodRecord) => Seg[];
  when: (start: number) => string;       // a recording's date and start, in the viewer's time zone
}
export interface SearchParams { q: string; tab: Tab; kind: number | null; when: string }
type Tab = "said" | "chapters";

const FIRST_ROWS = 20, MORE_ROWS = 40, FIRST_HITS = 3, MORE_HITS = 20;
const SORTS: [Sort, string][] = [["new", "NEWEST"], ["old", "OLDEST"], ["most", "MOST MATCHES"]];
const DAY = 86400;

/** The tab a search opens on. */
const firstTab = (): Tab => (saidSearch() ? "said" : "chapters");

let ctx: SearchCtx;
let cur: SearchParams = { q: "", tab: firstTab(), kind: null, when: "" };
let sort: Sort = "new";
let tabChosen = false; // picked by the viewer (or the address): what was said finding nothing doesn't switch then
let drawn = ""; // the parameters the tabs were drawn for
let counts = { said: "", chapters: "" };

/** The address's search, or null when it has none. */
export function paramsOf(u: URLSearchParams): SearchParams | null {
  const q = (u.get("q") ?? "").trim();
  if (!q) return null;
  const k = KINDS.findIndex(([name]) => name.toLowerCase() === (u.get("kind") ?? "").toLowerCase());
  return { q, tab: u.get("tab") === "chapters" ? "chapters" : firstTab(), kind: k >= 0 ? k : null, when: u.get("when") ?? "" };
}

/** The search's part of the address, onto the current one. */
export function writeUrl(u: URL, p: SearchParams | null): void {
  for (const k of ["q", "tab", "kind", "when"]) u.searchParams.delete(k);
  if (!p) return;
  u.searchParams.set("q", p.q);
  if (p.tab !== "said") u.searchParams.set("tab", p.tab);
  if (p.kind !== null) u.searchParams.set("kind", KINDS[p.kind]![0].toLowerCase());
  if (p.when) u.searchParams.set("when", p.when);
}
const replaceUrl = () => { const u = new URL(location.href); writeUrl(u, cur); history.replaceState(history.state, "", u); };

/** [from, to) of a WHEN choice. */
function range(when: string): { from: number | null; to: number | null } {
  const now = Date.now() / 1000;
  if (when === "month") return { from: now - 30 * DAY, to: null };
  if (when === "year") return { from: now - 365 * DAY, to: null };
  if (/^\d{4}$/.test(when)) return { from: Date.UTC(+when, 0, 1) / 1000, to: Date.UTC(+when + 1, 0, 1) / 1000 };
  return { from: null, to: null };
}

export function initSearch(c: SearchCtx): void {
  ctx = c;
  sort = stored<Sort>("dvr:said-sort", "new");
  if (!SORTS.some(([k]) => k === sort)) sort = "new";
  const bar = $("sfilters");
  // KIND: the breakdown's kinds, one at a time.
  const kinds = document.createElement("div");
  kinds.className = "sf-kinds"; kinds.setAttribute("role", "group"); kinds.setAttribute("aria-label", "Kind of segment");
  kinds.innerHTML = `<span class="lbl">KIND</span>`;
  const all = document.createElement("button");
  all.type = "button"; all.textContent = "ANY"; all.dataset.k = "";
  kinds.append(all);
  KINDS.forEach(([name, color], i) => {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.k = String(i); b.title = `Only what happened during ${name} segments`;
    b.innerHTML = `<i style="background:${color}"></i>`;
    b.append(name.toUpperCase());
    kinds.append(b);
  });
  kinds.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button[data-k]");
    if (!b) return;
    set({ kind: b.dataset.k ? Number(b.dataset.k) : null });
  });
  // WHEN and the order.
  const opts = document.createElement("div");
  opts.className = "sf-opts";
  opts.innerHTML = `<span class="sf-pair"><label class="lbl" for="sf-when">WHEN</label><select id="sf-when"></select></span>`
    + `<span class="sf-pair"><span class="lbl">ORDER</span><span class="seg" role="group" aria-label="Order" id="sf-sort"></span></span>`;
  for (const [k, label] of SORTS) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.sort = k; b.textContent = label;
    b.onclick = () => { sort = k; store("dvr:said-sort", k); draw(true); };
    opts.querySelector("#sf-sort")!.append(b);
  }
  bar.append(kinds, opts);
  $<HTMLSelectElement>("sf-when").onchange = (e) => set({ when: (e.target as HTMLSelectElement).value });
  for (const b of $("stabs").querySelectorAll<HTMLButtonElement>("button[data-tab]")) b.onclick = () => { tabChosen = true; set({ tab: b.dataset.tab as Tab }); };
}

let years: number[] = [], yearsFor = -1;
/** The WHEN menu's choices: any time, recent, then each year that has streams. */
function whenOptions() {
  const sel = $<HTMLSelectElement>("sf-when");
  // Years as WHEN reads them (UTC), worked out once per stream list.
  if (yearsFor !== ctx.vods().length) { yearsFor = ctx.vods().length; years = [...new Set(ctx.vods().map((v) => new Date(v.start * 1000).getUTCFullYear()))]; }
  const want = ["", "month", "year", ...years.map(String)];
  if (sel.options.length !== want.length) {
    sel.textContent = "";
    for (const v of want) sel.append(new Option(v === "" ? "ANY TIME" : v === "month" ? "PAST 30 DAYS" : v === "year" ? "PAST YEAR" : v, v));
  }
  sel.value = want.includes(cur.when) ? cur.when : "";
}

function set(p: Partial<SearchParams>) {
  cur = { ...cur, ...p };
  replaceUrl();
  draw(false);
}

/** Shows the search for these parameters; drawn again only if they changed. `typing`: made while the
 * box is typed in (the transcripts wait for a pause). */
export function showSearch(p: SearchParams, typing: boolean, fromAddress = false): void {
  if (fromAddress) tabChosen = p.tab !== firstTab();
  if (p.q !== cur.q && !fromAddress) { p = { ...p, tab: tabChosen ? cur.tab : firstTab() }; }
  cur = p;
  draw(false, typing);
}

/** The full stream list came (with chapters): the chapter matches again, now if the page is up. */
export function chaptersArrived(visible: boolean): void {
  if (!visible || !cur.q) { drawn = ""; return; }
  // What was said stays as drawn, unless a kind is picked (which needs the chapters).
  counts.chapters = "";
  drawChapters();
  if (cur.kind !== null && saidSearch()) drawSaid(false);
  tabCounts();
}

function draw(force: boolean, typing = false) {
  // The filter row and the tabs, as picked.
  for (const b of $("sfilters").querySelectorAll<HTMLElement>("button[data-k]")) b.setAttribute("aria-pressed", String(b.dataset.k === (cur.kind === null ? "" : String(cur.kind))));
  for (const b of $("sf-sort").querySelectorAll<HTMLElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.sort === sort));
  whenOptions();
  for (const b of $("stabs").querySelectorAll<HTMLElement>("button[data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === cur.tab));
  $("tab-said").hidden = cur.tab !== "said";
  $("tab-chapters").hidden = cur.tab !== "chapters";
  const key = JSON.stringify([cur.q, cur.kind, cur.when, sort]);
  if (key === drawn && !force) return;
  drawn = key;
  counts = { said: saidSearch() ? "…" : "", chapters: "" };
  drawChapters();
  if (saidSearch()) drawSaid(typing);
  tabCounts();
}

function tabCounts() {
  $("count-said").textContent = counts.said;
  $("count-chapters").textContent = counts.chapters;
}

// ---------- SAID ON STREAM ----------
function drawSaid(typing: boolean) {
  const box = $("tab-said");
  const vods = new Map(ctx.vods().map((v) => [v.id, v]));
  const kind = cur.kind;
  const q = parse(cur.q), r = range(cur.when);
  const panel = saidPanel({
    query: cur.q, vods, when: ctx.when, sort, typing,
    range: { from: Math.max(r.from ?? -Infinity, q.from ?? -Infinity), to: Math.min(r.to ?? Infinity, q.to ?? Infinity) },
    // Kick's copies of Destiny's streams are matched to the upload by the time of day.
    kind: kind === null ? null : {
      name: KINDS[kind]![0].toUpperCase(),
      has: (id, start, t) => {
        let v = vods.get(id), at = t;
        if (!v) { const w = start + t; v = ctx.vods().find((x) => x.start <= w && w < streamEnd(x)); at = v ? joinedTime(v.joins, w - v.start) : 0; }
        return !!v && ctx.segments(v).some((s) => s.kind === kind && at >= s.a && at < s.e);
      },
    },
    onCount: (n, more) => {
      if (!panel.isConnected) return;
      counts.said = `${n.toLocaleString("en")}${more ? "+" : ""}`;
      tabCounts();
      // Nothing said, but chapters or titles match: show those, unless a tab was picked.
      if (!n && !more && !tabChosen && cur.tab === "said" && counts.chapters !== "0") { cur = { ...cur, tab: "chapters" }; replaceUrl(); draw(false); }
    },
    onReady: () => {},
  });
  box.replaceChildren(panel);
}

// ---------- CHAPTERS & TITLES ----------
interface Hit { v: VodRecord; segs: Seg[]; title: boolean }
interface KickHit { r: KickRecord }

function drawChapters() {
  const box = $("tab-chapters");
  box.textContent = "";
  const q = parse(cur.q), match = textMatcher(cur.q), r = range(cur.when), kind = cur.kind;
  const from = Math.max(r.from ?? -Infinity, q.from ?? -Infinity), to = Math.min(r.to ?? Infinity, q.to ?? Infinity);
  const inRange = (u: number) => u >= from && u < to;
  const hits: (Hit | KickHit)[] = [];
  let chapters = 0;
  for (const v of ctx.vods()) {
    if (!inRange(v.start)) continue;
    const segs = ctx.segments(v).filter((s) => s.kind >= 0 && (kind === null || s.kind === kind) && match(s.low ?? s.text.toLowerCase()));
    const title = kind === null && match(v.title.toLowerCase());
    if (segs.length || title) { hits.push({ v, segs, title }); chapters += segs.length; }
  }
  // anythingelse's Kick recordings, while Kick keeps them: by title (they have no breakdown).
  const now = Date.now() / 1000;
  if (kind === null) for (const k of ctx.kick()) if (k[0] === "anythingelse" && k[3] > now && inRange(k[1]) && match(k[5].toLowerCase())) hits.push({ r: k });
  const startOf = (h: Hit | KickHit) => ("v" in h ? h.v.start : h.r[1]);
  const nOf = (h: Hit | KickHit) => ("v" in h ? h.segs.length + (h.title ? 1 : 0) : 1);
  hits.sort(sort === "old" ? (a, b) => startOf(a) - startOf(b) : sort === "most" ? (a, b) => nOf(b) - nOf(a) || startOf(b) - startOf(a) : (a, b) => startOf(b) - startOf(a));
  counts.chapters = hits.length.toLocaleString("en");

  const note = document.createElement("p");
  note.className = "said-note"; note.setAttribute("role", "status");
  const streams = hits.length === 1 ? "1 RECORDING" : `${hits.length.toLocaleString("en")} RECORDINGS`;
  note.textContent = !hits.length ? (kind === null ? "NO CHAPTER OR TITLE MATCHES" : `NO ${KINDS[kind]![0].toUpperCase()} CHAPTER MATCHES`)
    : `${chapters ? `${chapters.toLocaleString("en")} CHAPTERS IN ` : ""}${streams}${kind === null ? "" : ` · ${KINDS[kind]![0].toUpperCase()} ONLY`}`;
  const list = document.createElement("ol");
  list.className = "said-list";
  const more = document.createElement("button");
  more.type = "button"; more.className = "said-more";
  const about = document.createElement("p");
  about.className = "said-about";
  about.textContent = "Chapters from Last Week on Destiny's breakdown, and recording titles. Click a chapter to play it from its start.";
  box.append(note, list, more, about);
  const show = marker(cur.q);
  const add = (n: number) => {
    for (const h of hits.slice(list.children.length, list.children.length + n)) list.append("v" in h ? streamRow(h, show) : kickRow(h, show));
    more.hidden = list.children.length >= hits.length;
    more.textContent = `MORE (${(hits.length - list.children.length).toLocaleString("en")})`;
  };
  more.onclick = () => add(MORE_ROWS);
  add(FIRST_ROWS);
}

/** Text with what was searched for marked: the typed text as it is for plain words (so a half-typed
 * word marks too), otherwise the query's words. */
function marker(raw: string): (text: string) => DocumentFragment | string {
  const q = parse(raw);
  if (!q.plain) { const { words, prefixes } = marks(q); return (t) => marked(t, words, prefixes); }
  const needle = raw.trim().toLowerCase();
  return (t) => {
    const f = document.createDocumentFragment(), low = t.toLowerCase();
    let at = 0;
    for (let i = low.indexOf(needle); needle && i >= 0; i = low.indexOf(needle, i + needle.length)) {
      f.append(t.slice(at, i));
      const m = document.createElement("mark"); m.textContent = t.slice(i, i + needle.length); f.append(m);
      at = i + needle.length;
    }
    f.append(t.slice(at));
    return f;
  };
}

function head(href: string, pic: string | null, channel: string, date: string, title: string | Node, n: string): HTMLAnchorElement {
  const a = document.createElement("a");
  a.className = "said-head"; a.href = href;
  a.innerHTML = (pic ? `<img alt="" loading="lazy" width="96" height="54" src="${pic}">` : `<span class="said-pic"></span>`)
    + `<span class="d"></span><span class="ti"></span><span class="n"></span>`;
  if (!pic) a.querySelector(".said-pic")!.textContent = channel;
  a.querySelector(".d")!.textContent = date;
  a.querySelector(".ti")!.append(title);
  a.querySelector(".n")!.textContent = n;
  return a;
}

function streamRow(h: Hit, show: (t: string) => DocumentFragment | string): HTMLLIElement {
  const li = document.createElement("li"), v = h.v;
  const n = h.segs.length ? (h.segs.length === 1 ? "1 CHAPTER" : `${h.segs.length} CHAPTERS`) : "TITLE";
  li.append(head(watchUrl(v.id, h.segs[0]?.a ?? 0), `https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg`, "destiny",
    `${ctx.when(v.start)} · YOUTUBE`, h.title ? show(v.title) : v.title, n));
  if (!h.segs.length) return li;
  const lines = document.createElement("ol");
  lines.className = "said-lines";
  li.append(lines);
  let shown = 0;
  const more = document.createElement("button");
  more.type = "button"; more.className = "said-more";
  const add = (count: number) => {
    for (const s of h.segs.slice(shown, shown + count)) {
      const row = document.createElement("li"), a = document.createElement("a");
      a.className = "said-row"; a.href = watchUrl(v.id, s.a);
      const t = document.createElement("span"); t.className = "t"; t.textContent = fmt(s.a);
      const x = document.createElement("span"); x.className = "x";
      const [name, color] = KINDS[s.kind]!;
      // The kind's colour (its name already starts the chapter's: "Watching: …").
      const k = document.createElement("i"); k.className = "kind"; k.title = name; k.style.background = color;
      x.append(k, show(s.text));
      a.append(t, x); row.append(a); lines.append(row);
    }
    shown = Math.min(h.segs.length, shown + count);
    more.textContent = `${h.segs.length - shown} MORE IN THIS ONE`;
    if (shown >= h.segs.length) more.remove(); else if (!more.isConnected) li.append(more);
  };
  more.onclick = () => add(MORE_HITS);
  add(FIRST_HITS);
  return li;
}

function kickRow(h: KickHit, show: (t: string) => DocumentFragment | string): HTMLLIElement {
  const li = document.createElement("li"), [ch, start, , exp, src, title] = h.r;
  li.append(head(kickWatchUrl({ src, start, title, exp }, 0), null, ch, `${ctx.when(start)} · ${ch.toUpperCase()} · KICK`, show(title), "TITLE"));
  return li;
}
