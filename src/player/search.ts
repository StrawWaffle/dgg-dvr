// Searching this stream's chat, over what's already downloaded (the activity strip loads all of it
// in the background). "@name" or a name alone finds that chatter's messages; anything else, words.
import type { ChatMessage } from "../lib/types";
import { fixAt } from "../lib/sync";
import { fmt } from "../lib/time";
import { $ } from "../ui/dom";
import { now, state, vod, video, wall } from "./state";
import { osd } from "./deck";
import { loadedPieces } from "./chat";
import { showSide, side } from "./chapters";
import { setDelay } from "./main";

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
  setDelay(Math.round(v.start! + t + fixAt(v.fixes, t) - m.ts - SCREEN_LAG));
  osd(`SYNCED TO ${m.nick.toUpperCase()}`);
  showSide("chat");
}
function result(m: ChatMessage, canSync: boolean) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.type = "button";
  const t = document.createElement("span"); t.className = "t"; t.textContent = fmt(Math.max(0, video(m.ts)));
  const u = document.createElement("span"); u.className = "u"; u.textContent = m.nick;
  const x = document.createElement("span"); x.className = "x"; x.textContent = m.text;
  b.append(t, u, x);
  b.onclick = () => {
    if (!state.ready) return;
    state.focus = `${m.ts}-${m.nick}`; // highlighted when chat draws it
    state.player!.seekTo(Math.max(0, video(m.ts) - 3), true);
    showSide("chat");
  };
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
export function runSearch(): void {
  const q = $<HTMLInputElement>("chat-search").value.trim(), list = $("search-results"), note = $("search-note");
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
  $("chat-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 200); });
  $<HTMLFormElement>("search-form").onsubmit = (e) => { e.preventDefault(); runSearch(); };
  $("sync-find").onclick = () => showSide("search");
}
