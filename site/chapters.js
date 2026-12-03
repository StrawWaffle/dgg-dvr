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

// ---------- the side panel: chat, chapters, or a search of this stream's chat ----------
let side = "chat";
try { side = ["chapters", "search"].includes(localStorage.getItem("dvr:side")) ? localStorage.getItem("dvr:side") : "chat"; } catch { /* fine */ }
function showSide(which) {
  side = which;
  try { localStorage.setItem("dvr:side", which); } catch { /* fine */ }
  const hasCh = !!(state.vod && state.vod.chapters.length);
  if (which === "chapters" && !hasCh) which = "chat";
  $("side-tabs").hidden = false;
  $("tab-chapters").hidden = !hasCh;
  for (const [tab, panel] of [["chat", "lines"], ["chapters", "chap-list"], ["search", "search-panel"]]) {
    $(`tab-${tab}`).setAttribute("aria-selected", which === tab);
    $(panel).hidden = which !== tab;
  }
  $("resume").hidden = which !== "chat" || pinned;
  listNow = -2; // scroll the playing chapter into view
  if (which === "search") { $("chat-search").focus(); runSearch(); }
}
$("tab-chat").onclick = () => showSide("chat");
$("tab-chapters").onclick = () => showSide("chapters");
$("tab-search").onclick = () => showSide("search");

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
  saveRules();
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

// ---------- what to do with each kind of chapter: play, play fast, or skip ----------
// The viewer's own choice per kind, in this browser. A FAST chapter plays at the fast speed and
// the viewer's own speed comes back after it. Playback that runs into a SKIP chapter jumps to the
// next one it doesn't skip. Both say so, with a way back. A chapter picked by hand plays normally.
const PRESETS = [["PLAY ALL", {}], ["FAST AFK", { AFK: "fast" }], ["SKIP AFK", { AFK: "skip" }],
  ["FAST AFK + CHATTING", { AFK: "fast", Chatting: "fast" }]];
const RULES = [["play", "PLAY"], ["fast", "FAST"], ["skip", "SKIP"]];
let rules = {};
try {
  rules = JSON.parse(localStorage.getItem("dvr:chapters") || "null")
    || Object.fromEntries(JSON.parse(localStorage.getItem("dvr:skip") || "[]").map((k) => [k, "skip"])); // the first version's list
} catch { rules = {}; }
let fastRate = 2;
try { fastRate = +localStorage.getItem("dvr:fast") || 2; } catch { /* fine */ }
const ruleOf = (i) => { const k = chapterKind(i); return (k >= 0 && rules[KINDS[k][0]]) || "play"; };
const isSkipped = (i) => ruleOf(i) === "skip";
const isFast = (i) => ruleOf(i) === "fast";
let allowed = -1, lastI = null, lastT = null;
let userRate = 1, ourRate = null, fastI = -1; // speeds: the viewer's own, the one a FAST chapter set

function saveRules() {
  try {
    localStorage.setItem("dvr:chapters", JSON.stringify(rules));
    localStorage.setItem("dvr:fast", fastRate);
    localStorage.removeItem("dvr:skip");
  } catch { /* fine */ }
  const set = Object.entries(rules).filter(([, r]) => r !== "play");
  const fast = set.filter(([, r]) => r === "fast").map(([k]) => k), skip = set.filter(([, r]) => r === "skip").map(([k]) => k);
  const b = $("skip");
  b.querySelector(".lbl").textContent = !set.length ? "PLAY ALL"
    : set.length <= 2 ? [fast.length && `FAST ${fast.join(" + ")}`, skip.length && `SKIP ${skip.join(" + ")}`].filter(Boolean).join(" · ").toUpperCase()
    : [fast.length && `${fast.length} FAST`, skip.length && `${skip.length} SKIP`].filter(Boolean).join(" · ");
  b.classList.toggle("on", set.length > 0);
  const menu = $("skip-menu");
  menu.querySelectorAll("button[data-rule]").forEach((x) => x.setAttribute("aria-pressed", (rules[x.dataset.kind] || "play") === x.dataset.rule));
  menu.querySelectorAll("button[data-preset]").forEach((p) => {
    const want = PRESETS[+p.dataset.preset][1];
    p.setAttribute("aria-pressed", KINDS.every(([k]) => (want[k] || "play") === (rules[k] || "play")));
  });
  menu.querySelectorAll("button[data-rate]").forEach((x) => x.setAttribute("aria-pressed", +x.dataset.rate === fastRate));
  [...$("chap-list").children].forEach((li, i) => { li.classList.toggle("skip", isSkipped(i)); li.classList.toggle("fast", isFast(i)); });
  if (fastI >= 0) { fastI = -1; checkFast(); }
}
function fillRates() {
  const box = $("skip-menu").querySelector(".rates");
  const fast = rates().filter((r) => r > 1);
  box.querySelectorAll("button").forEach((x) => x.remove());
  if (!fast.includes(fastRate)) fastRate = fast[fast.length - 1] || 2;
  fast.forEach((r) => {
    const x = document.createElement("button");
    x.type = "button"; x.dataset.rate = r; x.textContent = `${r}×`;
    x.onclick = () => { fastRate = r; saveRules(); };
    box.append(x);
  });
  saveRules();
}
(() => {
  const menu = $("skip-menu");
  menu.innerHTML = `<p class="h">WHILE PLAYING</p><div class="presets"></div><div class="rules"></div>`
    + `<div class="rates"><span>FAST SPEED</span></div>`
    + `<p class="note">FAST plays those chapters sped up, then your own speed comes back. SKIP jumps past them. Either way a note says what happened, with a button to undo it. A chapter you pick yourself always plays normally. Saved in this browser.</p>`;
  PRESETS.forEach(([name], i) => {
    const p = document.createElement("button");
    p.type = "button"; p.dataset.preset = i; p.textContent = name;
    p.onclick = () => { rules = { ...PRESETS[i][1] }; saveRules(); };
    menu.querySelector(".presets").append(p);
  });
  KINDS.forEach(([name, color]) => {
    const row = document.createElement("div");
    row.className = "rule";
    row.innerHTML = `<i style="background:${color}"></i><span class="n"></span><span class="seg3"></span>`;
    row.querySelector(".n").textContent = name.toUpperCase();
    RULES.forEach(([rule, label]) => {
      const x = document.createElement("button");
      x.type = "button"; x.dataset.kind = name; x.dataset.rule = rule; x.textContent = label;
      x.onclick = () => { if (rule === "play") delete rules[name]; else rules[name] = rule; saveRules(); };
      row.querySelector(".seg3").append(x);
    });
    menu.querySelector(".rules").append(row);
  });
  $("skip").insertAdjacentHTML("afterbegin", icon("next"));
  $("skip").onclick = (e) => {
    e.stopPropagation(); menu.hidden = !menu.hidden; $("skip").setAttribute("aria-expanded", !menu.hidden);
    if (!menu.hidden) fillRates();
  };
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest("#skip-menu")) { menu.hidden = true; $("skip").setAttribute("aria-expanded", false); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { menu.hidden = true; $("skip").focus(); } });
  saveRules();
})();

// ---------- playback speed ----------
// The embed offers what getAvailablePlaybackRates says (0.25 to 2 today). YouTube's own keys
// (Shift+. and Shift+,) only reach the player while it has focus, so the page handles them too.
const rates = () => { try { const r = state.player.getAvailablePlaybackRates(); if (r && r.length) return r; } catch { /* not ready */ } return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]; };
function stepRate(dir) {
  if (!state.ready) return;
  const list = rates(), now = state.player.getPlaybackRate();
  const next = dir > 0 ? list.find((r) => r > now) : [...list].reverse().find((r) => r < now);
  if (next) state.player.setPlaybackRate(next);
  else osd(`SPEED ${now}× · ${dir > 0 ? "FASTEST" : "SLOWEST"}`);
}
// From the player's onPlaybackRateChange: ours (a FAST chapter), or the viewer's (keys or YouTube's menu).
function rateChanged(r) {
  if (ourRate !== null && r === ourRate) { showRate(); return; }
  userRate = r; ourRate = null;
  if (fastI >= 0) { allowed = fastI; fastI = -1; } // they chose a speed in a FAST chapter: keep theirs
  osd(`SPEED ${r}×`);
  showRate();
}
function showRate() {
  const r = state.ready ? state.player.getPlaybackRate() : 1;
  $("rate-read").textContent = fastI >= 0 ? `FAST ${r}×` : r !== 1 ? `SPEED ${r}×` : "";
  showSpeedKey(r, fastI >= 0);
}
function endFast() {
  fastI = -1; ourRate = null;
  if (state.ready && state.player.getPlaybackRate() !== userRate) state.player.setPlaybackRate(userRate);
  showRate();
}
function checkFast() {
  const i = chapterAt(state.ready ? state.player.getCurrentTime() || 0 : 0);
  const fast = i >= 0 && i !== allowed && isFast(i) && fastRate > userRate;
  if (fast && fastI !== i) {
    const kind = KINDS[chapterKind(i)][0].toUpperCase();
    if (fastI < 0) {
      osd(`${kind} AT ${fastRate}×`);
      toast(`Playing ${kind} at ${fastRate}×: ${chapterText(i)}`, ["NORMAL SPEED", () => { allowed = i; endFast(); }]);
    }
    fastI = i; ourRate = fastRate;
    if (state.player.getPlaybackRate() !== fastRate) state.player.setPlaybackRate(fastRate);
    showRate();
  } else if (!fast && fastI >= 0) endFast();
}

// Called from tick() with the playing time.
function chapterTick(t) {
  const ch = state.vod.chapters;
  if (!ch.length) { if (fastI >= 0) endFast(); return; }
  const i = chapterAt(t);
  syncChapterList(i);
  // Only when playback itself ran into the chapter: not after a seek, and not when opened there.
  const ranInto = playing() && lastI !== null && i !== lastI && t - lastT >= 0 && t - lastT < 2.5 * Math.max(1, fastRate);
  if (i !== lastI && i !== allowed) allowed = -1;
  lastI = i; lastT = t;
  checkFast();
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
  allowed = -1; lastI = null; lastT = null; listNow = -2; fastI = -1; ourRate = null;
  fillChapterList();
}
