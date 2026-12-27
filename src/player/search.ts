// Searching this stream's chat, over what's already downloaded (the activity strip loads all of it
// in the background). "@name" or a name alone finds that chatter's messages; anything else, words.
// SAID searches what was said instead, the stream's transcript (../lib/said.ts, loaded only then).
import type { ChatMessage } from "../lib/types";
import { shiftAt } from "../lib/sync";
import { fmt } from "../lib/time";
import { $, store, stored } from "../ui/dom";
import { now, shown, state, vod, video, wall } from "./state";
import { osd } from "./deck";
import { loadedPieces } from "./chat";
import { showSide, side } from "./chapters";
import { setDelay } from "./main";
import { drawHeat } from "./heat";

const MAX_RESULTS = 300;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
// A message the viewer can see on screen in the video: messages near the current moment get a
// SYNC button that moves chat so that message arrives now. Destiny's on-screen chat shows a
// message about 6 s after it was sent, so chat is set to show it 6 s after its time.
const NEAR = 1800; // s either side of now that can be synced to (rough timing is rarely further off)
const SCREEN_LAG = 6;
function syncTo(m: ChatMessage) {
  if (!state.ready) return;
  const t = now(), v = vod();
  setDelay(Math.round(v.start! + t + shiftAt(v, t) - m.ts - SCREEN_LAG));
  osd(`SYNCED TO ${m.nick.toUpperCase()}`);
  showSide("chat");
}
// The result opened last, marked in the list: the search stays open so the next ones can be gone
// through, and the list is drawn again while chat is still loading.
let opened = "";
function openable(b: HTMLButtonElement, key: string, to: () => number) {
  b.dataset.key = key;
  if (key === opened) b.setAttribute("aria-current", "true");
  b.onclick = () => {
    if (!state.ready) return;
    opened = key;
    for (const x of $("search-results").querySelectorAll<HTMLElement>("button[data-key]")) {
      if (x.dataset.key === key) x.setAttribute("aria-current", "true"); else x.removeAttribute("aria-current");
    }
    state.player!.seekTo(Math.max(0, to()), true);
  };
}
function result(m: ChatMessage, canSync: boolean) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.type = "button";
  const t = document.createElement("span"); t.className = "t"; t.textContent = shown(Math.max(0, video(m.ts)));
  const u = document.createElement("span"); u.className = "u"; u.textContent = m.nick;
  const x = document.createElement("span"); x.className = "x"; x.textContent = m.text;
  b.append(t, u, x);
  openable(b, `${m.ts}-${m.nick}`, () => {
    state.focus = `${m.ts}-${m.nick}`; // highlighted when chat draws it
    return video(m.ts) - 3;
  });
  li.append(b);
  if (canSync) {
    const s = document.createElement("button");
    s.type = "button"; s.className = "sync"; s.textContent = "SYNC";
    s.title = "I can see this message on screen now: move chat so it arrives here";
    s.onclick = () => syncTo(m);
    li.append(s);
  }
  return li;
}
// ---------- SAID: the stream's transcript ----------
type Mode = "chat" | "said";
let mode: Mode = "chat";
let saidRun = 0;
const said = () => import("../lib/said");
const LEAD = 2; // s before a line, so its first word isn't cut

function setMode(m: Mode, keep = true) {
  mode = m;
  if (keep) store("dvr:search-mode", m);
  for (const b of $("search-mode").querySelectorAll<HTMLElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.mode === m));
  const input = $<HTMLInputElement>("chat-search");
  input.placeholder = m === "said" ? "Words said on this stream" : "Words in chat, or @name";
  input.setAttribute("aria-label", m === "said" ? "Search what was said on this stream" : "Search this stream's chat");
  if (m === "chat") clearSaid();
}

function clearSaid() {
  if (!state.said.minutes.size) return;
  state.said = { id: "", minutes: new Set() };
  if (state.vod) drawHeat(now());
}

/** Shows SAID when the tape has a transcript; asks the transcripts' list only once. */
async function offerSaid(): Promise<boolean> {
  const id = state.vod?.id;
  if (!id) { $("search-mode").hidden = true; return false; } // a Kick recording may have Kick's own captions
  const has = !!(await (await said()).transcriptOf(id).catch(() => null));
  if (state.vod?.id !== id) return false;
  $("search-mode").hidden = !has;
  return has;
}

async function runSaid(q: string) {
  const run = ++saidRun, list = $("search-results"), note = $("search-note"), v = state.vod!;
  const lib = await said();
  const t = await lib.transcriptOf(v.id).catch(() => null);
  if (run !== saidRun) return;
  if (!t) { note.textContent = "No transcript for this stream."; return; }
  const { parse, marks } = await import("../lib/query");
  // The overview's syntax ("exact phrase", a | b, -word, word*, NEAR/5); the last word may be half typed.
  const query = parse(q, true);
  if (!query.pos) {
    clearSaid();
    note.textContent = query.errors[0] ? `${query.errors[0]}.` : query.neg.length ? "Say what to find, not only what to leave out."
      : "Find when something was said in this stream: type a few words, or \"an exact phrase\". Hits light up amber on the strip under the video. From automatic captions, so names are often misheard.";
    return;
  }
  note.textContent = "Searching…";
  let lines: Awaited<ReturnType<typeof lib.hour>>;
  try { lines = (await Promise.all(Array.from({ length: t.hours }, (_, h) => lib.hour(v.id, h)))).flat(); }
  catch (e) {
    if (run !== saidRun) return;
    note.textContent = e instanceof lib.Refused ? "Transcripts of only so many streams an hour can be read here. Try again later." : "Couldn't load the transcript.";
    return;
  }
  if (run !== saidRun) return;
  // Words within a minute or two of each other, as the overview's index matches (a word's minute and the ones either side).
  const hits = lib.matchLines(lines, query, 120);
  state.said = { id: v.id, minutes: new Set(hits.map((i) => Math.floor(lines[i]!.t / 60))) };
  drawHeat(now());
  const excluded = !hits.length && query.neg.length && lib.matchLines(lines, { ...query, neg: [] }, 120).length;
  note.textContent = hits.length ? `Said ${hits.length === 1 ? "once" : `${hits.length} times`}${hits.length > MAX_RESULTS ? `, first ${MAX_RESULTS} shown` : ""} · amber on the strip${query.errors.length ? ` · ${query.errors[0]}` : ""}`
    : excluded ? "Said, but this stream also says what you left out (-)."
    : "Not said in this stream (or the captions misheard it).";
  const { words, prefixes } = marks(query);
  for (const i of hits.slice(0, MAX_RESULTS)) {
    const l = lines[i]!, next = lines[i + 1];
    const li = document.createElement("li"), b = document.createElement("button");
    b.type = "button";
    const ts = document.createElement("span"); ts.className = "t"; ts.textContent = fmt(l.t);
    b.append(ts, lib.marked(l.text + (next && next.t - l.t < 15 ? " " + lib.clip(next.text, 70, false) : ""), words, prefixes));
    openable(b, `${v.id}@${l.t}`, () => l.t - LEAD);
    li.append(b);
    list.append(li);
  }
}

/** A link from the overview's SAID results (&said=): this search, open. */
export function openSaid(q: string): void {
  $<HTMLInputElement>("chat-search").value = q;
  setMode("said", false);
  void offerSaid().then((ok) => { if (!ok) setMode("chat", false); showSide("search"); });
}

export function runSearch(): void {
  const q = $<HTMLInputElement>("chat-search").value.trim(), list = $("search-results"), note = $("search-note");
  void offerSaid().then((ok) => { if (!ok && mode === "said") { setMode("chat", false); runSearch(); } });
  if (mode === "said") { list.textContent = ""; if (state.vod) void runSaid(q); return; }
  saidRun++;
  list.textContent = "";
  if (!state.vod || !state.vod.start) { note.textContent = "No chat for this video yet."; return; }
  const { have, of, all } = loadedPieces();
  const loading = have < of ? ` · chat ${Math.round(have / of * 100)}% loaded, more as it comes` : "";
  if (!q) { note.textContent = `Type a word, or @name for one chatter. A message on screen in the video? Search for it and press SYNC to line chat up with it${loading}.`; return; }
  const name = q.startsWith("@") ? q.slice(1).toLowerCase() : null;
  const words = q.toLowerCase();
  const byName = name || (!/\s/.test(words) && all.some((m) => m.nick.toLowerCase() === words) ? words : null);
  const hits = all.filter((m) => byName ? m.nick.toLowerCase() === byName : m.text.toLowerCase().includes(words))
    .sort((a, b) => a.ts - b.ts || a.n - b.n);
  note.textContent = `${hits.length} ${byName ? `messages from ${byName}` : "messages"}${hits.length > MAX_RESULTS ? `, first ${MAX_RESULTS} shown` : ""}${loading}`;
  // Those near the current moment first, closest first, with SYNC; then the whole stream.
  const at = state.ready ? wall(now()) : null;
  const near = at === null ? [] : hits.filter((m) => Math.abs(m.ts - at) <= NEAR).sort((a, b) => Math.abs(a.ts - at) - Math.abs(b.ts - at)).slice(0, 30);
  const head = (text: string) => { const li = document.createElement("li"); li.className = "head"; li.textContent = text; list.append(li); };
  if (near.length) {
    head("NEAR NOW · SYNC IF YOU SEE IT ON SCREEN");
    for (const m of near) list.append(result(m, true));
    head("WHOLE STREAM");
  }
  for (const m of hits.slice(0, MAX_RESULTS)) list.append(result(m, false));
  if (loading) { clearTimeout(searchTimer); searchTimer = setTimeout(() => side === "search" && runSearch(), 3000); }
}

export function initSearch(): void {
  // What was said first: it's what the tab is most often opened for. A stream without a
  // transcript falls back to chat (offerSaid); FIND, for lining chat up, always opens chat.
  setMode(stored<Mode>("dvr:search-mode", "said") === "chat" ? "chat" : "said", false);
  for (const b of $("search-mode").querySelectorAll<HTMLElement>("button")) b.onclick = () => { setMode(b.dataset.mode as Mode); runSearch(); $("chat-search").focus(); };
  $("chat-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 200); });
  $<HTMLFormElement>("search-form").onsubmit = (e) => { e.preventDefault(); runSearch(); };
  $("sync-find").onclick = () => { setMode("chat", false); showSide("search"); };
}
