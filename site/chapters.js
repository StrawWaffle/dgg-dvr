"use strict";
// Chapters on the player: the list beside chat, skipping kinds of chapter, snapping strip
// clicks to chapter starts, and the end card. Uses app.js's state, press(), osd() and fmt().

const chapterAt = (t) => {
  let i = -1;
  (state.vod ? state.vod.chapters : []).forEach(([c], j) => { if (c <= t + 0.5) i = j; });
  return i;
};
const chapterKind = (i) => kindOf(state.vod.chapters[i][1]);
const chapterText = (i) => state.vod.chapters[i][1].replace(/^[^:]{1,30}:\s*/, "");

// ---------- the side panel: chat or chapters ----------
let side = "chat";
try { side = localStorage.getItem("dvr:side") === "chapters" ? "chapters" : "chat"; } catch { /* fine */ }
function showSide(which) {
  side = which;
  try { localStorage.setItem("dvr:side", which); } catch { /* fine */ }
  const hasCh = !!(state.vod && state.vod.chapters.length);
  if (!hasCh) which = "chat";
  $("side-tabs").hidden = !hasCh;
  $("tab-chat").setAttribute("aria-selected", which === "chat");
  $("tab-chapters").setAttribute("aria-selected", which === "chapters");
  $("lines").hidden = which !== "chat";
  $("chap-list").hidden = which !== "chapters";
  $("resume").hidden = which === "chapters" || pinned;
  listNow = -2; // scroll the playing chapter into view
}
$("tab-chat").onclick = () => showSide("chat");
$("tab-chapters").onclick = () => showSide("chapters");

function fillChapterList() {
  const list = $("chap-list");
  list.textContent = "";
  (state.vod ? state.vod.chapters : []).forEach(([t, label], i) => {
    const k = kindOf(label);
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button"; b.dataset.i = i;
    b.innerHTML = `<span class="t"></span><i style="background:${k >= 0 ? KINDS[k][1] : "#2a3330"}"></i><span class="body"><span class="k"></span><span class="x"></span></span>`;
    b.querySelector(".t").textContent = fmt(t);
    b.querySelector(".k").textContent = k >= 0 ? KINDS[k][0].toUpperCase() : (label.match(/^([^:]{1,30}):/) || [, ""])[1].toUpperCase();
    b.querySelector(".x").textContent = label.replace(/^[^:]{1,30}:\s*/, "");
    li.append(b);
    list.append(li);
  });
  markSkipped();
  showSide(side);
}
$("chap-list").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-i]");
  if (!b || !state.ready) return;
  const i = +b.dataset.i;
  allowed = i; // chosen on purpose: play it even if its kind is skipped
  state.player.seekTo(state.vod.chapters[i][0], true);
});
let listNow = -2;
function syncChapterList(i) {
  if (i === listNow) return;
  const list = $("chap-list");
  list.querySelectorAll("li.now").forEach((li) => li.classList.remove("now"));
  const li = list.children[i];
  if (li) {
    li.classList.add("now");
    if (!list.hidden) li.scrollIntoView({ block: listNow === -2 ? "center" : "nearest" });
  }
  listNow = i;
}

// ---------- skipping kinds of chapter ----------
// The kinds to skip are the viewer's own, in this browser. Playback that runs into a skipped
// chapter jumps to the next one that isn't, and says so with a way back.
const PRESETS = [["NOTHING", []], ["AFK", ["AFK"]], ["AFK + CHATTING", ["AFK", "Chatting"]]];
let skipKinds = new Set();
try { skipKinds = new Set(JSON.parse(localStorage.getItem("dvr:skip") || "[]")); } catch { /* fine */ }
const isSkipped = (i) => { const k = chapterKind(i); return k >= 0 && skipKinds.has(KINDS[k][0]); };
let allowed = -1, lastI = null, lastT = null;

function saveSkip() {
  try { localStorage.setItem("dvr:skip", JSON.stringify([...skipKinds])); } catch { /* fine */ }
  const b = $("skip");
  const n = skipKinds.size;
  b.querySelector(".lbl").textContent = n === 0 ? "SKIP: OFF" : n <= 2 ? `SKIP: ${[...skipKinds].join(" + ").toUpperCase()}` : `SKIP: ${n} KINDS`;
  b.classList.toggle("on", n > 0);
  const menu = $("skip-menu");
  menu.querySelectorAll("input[data-kind]").forEach((c) => (c.checked = skipKinds.has(c.dataset.kind)));
  menu.querySelectorAll("button[data-preset]").forEach((p) => {
    const set = PRESETS[+p.dataset.preset][1];
    p.setAttribute("aria-pressed", set.length === skipKinds.size && set.every((k) => skipKinds.has(k)));
  });
  markSkipped();
}
function markSkipped() {
  [...$("chap-list").children].forEach((li, i) => li.classList.toggle("skip", isSkipped(i)));
}
(() => {
  const menu = $("skip-menu");
  menu.innerHTML = `<p class="h">SKIP THESE WHILE PLAYING</p><div class="presets"></div><div class="kinds"></div>`
    + `<p class="note">When playback reaches one, it jumps to the next chapter you keep and shows what it skipped, with a button to go back. Picking a chapter yourself always plays it. Saved in this browser.</p>`;
  PRESETS.forEach(([name], i) => {
    const p = document.createElement("button");
    p.type = "button"; p.dataset.preset = i; p.textContent = name;
    p.onclick = () => { skipKinds = new Set(PRESETS[i][1]); saveSkip(); };
    menu.querySelector(".presets").append(p);
  });
  KINDS.forEach(([name, color]) => {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" data-kind="${name}"><i style="background:${color}"></i>`;
    l.append(name.toUpperCase());
    l.querySelector("input").onchange = (e) => { if (e.target.checked) skipKinds.add(name); else skipKinds.delete(name); saveSkip(); };
    menu.querySelector(".kinds").append(l);
  });
  $("skip").insertAdjacentHTML("afterbegin", icon("next"));
  $("skip").onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; $("skip").setAttribute("aria-expanded", !menu.hidden); };
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest("#skip-menu")) { menu.hidden = true; $("skip").setAttribute("aria-expanded", false); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { menu.hidden = true; $("skip").focus(); } });
  saveSkip();
})();

// Called from tick() with the playing time.
function chapterTick(t) {
  const ch = state.vod.chapters;
  if (!ch.length) return;
  const i = chapterAt(t);
  syncChapterList(i);
  // Only when playback itself ran into the chapter: not after a seek, and not when opened there.
  const ranInto = playing() && lastI !== null && i !== lastI && t - lastT >= 0 && t - lastT < 2.5;
  if (i !== lastI && i !== allowed) allowed = -1;
  lastI = i; lastT = t;
  if (!ranInto || i < 0 || i === allowed || !isSkipped(i)) return;
  let j = i;
  while (j < ch.length && isSkipped(j)) j++;
  const kinds = [...new Set(ch.slice(i, j).map((_, n) => KINDS[chapterKind(i + n)][0]))].join(", ").toUpperCase();
  if (j >= ch.length) {
    toast(`The rest of this stream is ${kinds}, which you skip. Playing it anyway.`, null);
    allowed = i;
    return;
  }
  const what = j - i === 1 ? `${kinds}: ${chapterText(i)}` : `${j - i} CHAPTERS (${kinds})`;
  lastI = j; lastT = ch[j][0];
  state.player.seekTo(ch[j][0], true);
  osd(`SKIPPED ${kinds}`);
  toast(`Skipped ${what} · ${fmt(ch[j][0] - ch[i][0])}`, ["WATCH IT", () => { allowed = i; lastI = i; lastT = ch[i][0]; state.player.seekTo(ch[i][0], true); }]);
}

// ---------- toast: a short note over the bottom of the player ----------
let toastTimer;
function toast(text, action) {
  const el = $("toast");
  el.textContent = "";
  const s = document.createElement("span"); s.textContent = text; el.append(s);
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = action[0];
    b.onclick = () => { action[1](); el.hidden = true; };
    el.append(b);
  }
  const x = document.createElement("button");
  x.type = "button"; x.className = "x"; x.textContent = "×"; x.title = "Close"; x.onclick = () => (el.hidden = true);
  el.append(x);
  el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.hidden = true), 8000);
}

// ---------- the strip: clicks near a chapter mark land on its start ----------
function snapTime(s) {
  const ch = state.vod.chapters;
  if (!ch.length) return s;
  const near = 6 / $("heat").clientWidth * state.vod.duration; // 6 px either side
  let best = null;
  for (const [c] of ch) if (Math.abs(c - s) <= near && (best === null || Math.abs(c - s) < Math.abs(best - s))) best = c;
  return best === null ? s : best;
}
// ---------- the end card: recent streams instead of YouTube's end screen ----------
function onPlayerState(s) {
  if (s === 0) showEndCard(); else if (s === 1 || s === 3) $("endcard").hidden = true;
}
function showEndCard() {
  const card = $("endcard"), vods = state.vods, at = vods.findIndex((v) => v.id === state.vod.id);
  const next = at > 0 ? vods[at - 1] : null; // the list is newest first
  const recent = vods.filter((v) => v.id !== state.vod.id && v !== next).slice(0, next ? 5 : 6);
  const tile = (v, big) => {
    const a = document.createElement("a");
    a.className = "card" + (big ? " next" : "");
    a.href = `watch.html?v=${encodeURIComponent(v.id)}`;
    a.innerHTML = `<span class="th"><img alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg"><span class="len"></span></span><span class="meta"></span><span class="ti"></span>`;
    a.querySelector(".len").textContent = fmt(v.duration);
    a.querySelector(".meta").textContent = (big ? "UP NEXT · " : "") + v.date;
    a.querySelector(".ti").textContent = v.title.replace(/^\d{4}[- ]\d\d[- ]\d\d\s+(destiny\s+)?/i, "") || v.title;
    a.onclick = (e) => { e.preventDefault(); card.hidden = true; open(v.id, 0, null); };
    return a;
  };
  card.textContent = "";
  const head = document.createElement("div");
  head.className = "head";
  head.innerHTML = `<span>END OF TAPE</span><span class="keys"><button type="button" class="again">REPLAY</button><button type="button" class="x" title="Close">×</button></span>`;
  head.querySelector(".again").onclick = () => { card.hidden = true; state.player.seekTo(0, true); state.player.playVideo(); };
  head.querySelector(".x").onclick = () => (card.hidden = true);
  const grid = document.createElement("div");
  grid.className = "cards";
  if (next) grid.append(tile(next, true));
  recent.forEach((v) => grid.append(tile(v, false)));
  const more = document.createElement("a");
  more.className = "more"; more.href = "./"; more.textContent = "ALL STREAMS →";
  card.append(head, grid, more);
  card.hidden = false;
}

// Called from open() for each new tape.
function chaptersOpened() {
  $("endcard").hidden = true; $("toast").hidden = true;
  allowed = -1; lastI = null; lastT = null; listNow = -2;
  fillChapterList();
}
