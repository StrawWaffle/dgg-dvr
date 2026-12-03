"use strict";
// Chat extras: searching this stream's chat, highlighting or hiding chatters, and a chat
// column you can resize. Uses app.js's state, videoAt(), fmt(), osd() and chapters.js's showSide().

// ---------- search ----------
// Over the chat already downloaded for this stream (the activity strip loads all of it in the
// background). "@name" or a name alone finds that chatter's messages; anything else, words.
const MAX_RESULTS = 300;
let searchTimer;
// A message the viewer can see on screen in the video: messages near the current moment get a
// SYNC button that moves chat so that message arrives now. Destiny's on-screen chat shows a
// message about 6 s after it was sent, so chat is set to show it 6 s after its time.
const NEAR = 1800; // s either side of now that can be synced to (rough timing is rarely further off)
const SCREEN_LAG = 6;
function syncTo(m) {
  if (!state.ready) return;
  const t = state.player.getCurrentTime() || 0;
  setDelay(Math.round(state.vod.start + t + fixAt(t) - m.ts - SCREEN_LAG));
  osd(`SYNCED TO ${m.nick.toUpperCase()}`);
  showSide("chat");
}
function result(m, canSync) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.type = "button";
  const t = document.createElement("span"); t.className = "t"; t.textContent = fmt(Math.max(0, videoAt(m.ts)));
  const u = document.createElement("span"); u.className = "u"; u.textContent = m.nick;
  const x = document.createElement("span"); x.className = "x"; x.textContent = m.text;
  b.append(t, u, x);
  b.onclick = () => {
    if (!state.ready) return;
    state.focus = `${m.ts}-${m.nick}`; // highlighted when chat draws it
    state.player.seekTo(Math.max(0, videoAt(m.ts) - 3), true);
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
function runSearch() {
  const q = $("chat-search").value.trim(), list = $("search-results"), note = $("search-note");
  list.textContent = "";
  if (!state.vod || !state.vod.start) { note.textContent = "No chat for this video yet."; return; }
  const n = Math.ceil(state.vod.duration / PIECE) + 1;
  let have = 0;
  const all = [];
  for (let i = 0; i < n; i++) { const p = state.pieces.get(i); if (Array.isArray(p)) { have++; all.push(...p); } }
  const loading = have < n ? ` · chat ${Math.round(have / n * 100)}% loaded, more as it comes` : "";
  if (!q) { note.textContent = `Type a word, or @name for one chatter. A message on screen in the video? Search for it and press SYNC to line chat up with it${loading}.`; return; }
  const name = q.startsWith("@") ? q.slice(1).toLowerCase() : null;
  const words = q.toLowerCase();
  const byName = name || (!/\s/.test(words) && all.some((m) => m.nick.toLowerCase() === words) ? words : null);
  const hits = all.filter((m) => byName ? m.nick.toLowerCase() === byName : m.text.toLowerCase().includes(words))
    .sort((a, b) => a.ts - b.ts || a.n - b.n);
  note.textContent = `${hits.length} ${byName ? `messages from ${byName}` : "messages"}${hits.length > MAX_RESULTS ? `, first ${MAX_RESULTS} shown` : ""}${loading}`;
  // Those near the current moment first, closest first, with SYNC; then the whole stream.
  const now = state.ready ? wallAt(state.player.getCurrentTime() || 0) : null;
  const near = now === null ? [] : hits.filter((m) => Math.abs(m.ts - now) <= NEAR).sort((a, b) => Math.abs(a.ts - now) - Math.abs(b.ts - now)).slice(0, 30);
  const head = (text) => { const li = document.createElement("li"); li.className = "head"; li.textContent = text; list.append(li); };
  if (near.length) {
    head("NEAR NOW · SYNC IF YOU SEE IT ON SCREEN");
    for (const m of near) list.append(result(m, true));
    head("WHOLE STREAM");
  }
  for (const m of hits.slice(0, MAX_RESULTS)) list.append(result(m, false));
  if (loading) { clearTimeout(searchTimer); searchTimer = setTimeout(() => side === "search" && runSearch(), 3000); }
}
$("chat-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 200); });
$("search-form").onsubmit = (e) => { e.preventDefault(); runSearch(); };
$("sync-find").onclick = () => showSide("search");

// ---------- chatters: highlight or hide ----------
// Click a name in chat for a small menu. The lists live in this browser and show in the ⚙ menu.
let people = { hl: [], hide: [] };
try { people = { hl: [], hide: [], ...JSON.parse(localStorage.getItem("dvr:people") || "{}") }; } catch { /* fine */ }
const css = document.createElement("style");
document.head.append(css);
function applyPeople() {
  const sel = (n) => `#lines li[data-username="${CSS.escape(n)}"]`;
  css.textContent = people.hl.map((n) => `${sel(n)} { background: #262212; box-shadow: inset 2px 0 #c9a640; }`).join("\n")
    + "\n" + people.hide.map((n) => `${sel(n)} { display: none; }`).join("\n");
  try { localStorage.setItem("dvr:people", JSON.stringify(people)); } catch { /* fine */ }
  const box = $("chat-menu").querySelector(".people");
  box.textContent = "";
  for (const [list, label] of [["hl", "HIGHLIGHTED"], ["hide", "HIDDEN"]]) {
    if (!people[list].length) continue;
    const p = document.createElement("p"); p.className = "k"; p.textContent = label; box.append(p);
    for (const n of people[list]) {
      const row = document.createElement("div"); row.className = "who";
      const s = document.createElement("span"); s.textContent = n;
      const x = document.createElement("button"); x.type = "button"; x.textContent = "×"; x.title = `Stop ${list === "hl" ? "highlighting" : "hiding"} ${n}`;
      x.onclick = (e) => { e.stopPropagation(); people[list] = people[list].filter((y) => y !== n); applyPeople(); };
      row.append(s, x); box.append(row);
    }
  }
  if (!box.children.length) { const p = document.createElement("p"); p.className = "k"; p.textContent = "CLICK A NAME IN CHAT TO HIGHLIGHT OR HIDE THEM"; box.append(p); }
}
function toggleIn(list, n) {
  const other = list === "hl" ? "hide" : "hl";
  people[other] = people[other].filter((y) => y !== n);
  people[list] = people[list].includes(n) ? people[list].filter((y) => y !== n) : [...people[list], n];
  applyPeople();
}
const userMenu = $("user-menu");
$("lines").addEventListener("click", (e) => {
  const a = e.target.closest("a.user");
  if (!a) return;
  e.stopPropagation();
  const n = a.closest("li").dataset.username, shown = a.textContent;
  userMenu.textContent = "";
  const head = document.createElement("p"); head.textContent = shown; userMenu.append(head);
  for (const [label, fn] of [
    [people.hl.includes(n) ? "STOP HIGHLIGHTING" : "HIGHLIGHT", () => toggleIn("hl", n)],
    [people.hide.includes(n) ? "SHOW AGAIN" : "HIDE", () => { toggleIn("hide", n); osd(people.hide.includes(n) ? `HIDING ${shown}` : `SHOWING ${shown}`); }],
    ["THEIR MESSAGES", () => { $("chat-search").value = "@" + shown; showSide("search"); }],
  ]) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = label;
    b.onclick = () => { userMenu.hidden = true; fn(); };
    userMenu.append(b);
  }
  const box = $("chat").getBoundingClientRect(), r = a.getBoundingClientRect(), z = pageZoom();
  userMenu.hidden = false;
  userMenu.style.left = Math.min((r.left - box.left) / z, box.width / z - userMenu.offsetWidth - 8) + "px";
  userMenu.style.top = Math.min((r.bottom - box.top) / z + 4, box.height / z - userMenu.offsetHeight - 8) + "px";
});
document.addEventListener("click", (e) => { if (!userMenu.hidden && !e.target.closest("#user-menu")) userMenu.hidden = true; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") userMenu.hidden = true; });
$("lines").addEventListener("scroll", () => (userMenu.hidden = true));
(() => {
  const box = document.createElement("div");
  box.className = "people";
  $("chat-menu").append(box);
  applyPeople();
})();

// ---------- resizing the chat column ----------
// Drag its inner edge (left, or right when chat is on the left); double-click for the default. Wide screens only (on phones chat sits below).
const CHAT_W = 380;
function setChatWidth(w) {
  w = Math.round(Math.max(260, Math.min(w, window.innerWidth / pageZoom() * 0.6)));
  $("chat").style.width = w === CHAT_W ? "" : w + "px";
  try { if (w === CHAT_W) localStorage.removeItem("dvr:chatw"); else localStorage.setItem("dvr:chatw", w); } catch { /* fine */ }
}
try { const w = +localStorage.getItem("dvr:chatw"); if (w) setChatWidth(w); } catch { /* fine */ }
$("chat-resize").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  const handle = $("chat-resize");
  handle.setPointerCapture(e.pointerId);
  document.body.classList.add("resizing"); // the video frame would swallow the pointer otherwise
  const move = (ev) => setChatWidth((document.body.classList.contains("chat-left") ? ev.clientX : window.innerWidth - ev.clientX) / pageZoom());
  const up = () => { handle.removeEventListener("pointermove", move); document.body.classList.remove("resizing"); };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up, { once: true });
  handle.addEventListener("pointercancel", up, { once: true });
});
$("chat-resize").addEventListener("dblclick", () => setChatWidth(CHAT_W));
