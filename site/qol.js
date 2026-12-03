"use strict";
// Small conveniences on the deck: a speed key that cycles, a sleep timer, and screenshots.
// Uses app.js's state, press() and osd(), and chapters.js's rates() and chapterAt().

// ---------- speed: one key, cycling 1x, 1.25x, 1.5x, 1.75x, 2x (what the player offers) ----------
function cycleSpeed(dir = 1) {
  if (!state.ready) return;
  press("speed");
  const list = rates().filter((r) => r >= 1);
  const now = state.player.getPlaybackRate();
  let i = list.indexOf(now);
  if (i < 0) i = list.findIndex((r) => r > now) - 1;
  state.player.setPlaybackRate(list[(i + dir + list.length) % list.length]);
}
$("speed").onclick = () => cycleSpeed(1);
$("speed").oncontextmenu = (e) => { e.preventDefault(); cycleSpeed(-1); }; // right click goes back
// Called by chapters.js whenever the speed changes.
function showSpeedKey(r, fast) {
  $("speed").textContent = `${r}×`;
  $("speed").classList.toggle("on", r !== 1);
  $("speed").classList.toggle("fast", !!fast);
}

// ---------- sleep timer ----------
// A click steps OFF, 15, 30, 60 min, END OF CHAPTER, OFF; a right click asks for any number of
// minutes. The last 20 s fade the sound out, then the video pauses and the volume comes back.
const SLEEP = [0, 15, 30, 60, "chapter"];
let sleep = 0, sleepAt = 0, sleepChapter = -1, fadeFrom = null; // sleep: 0, minutes, or "chapter"
function setSleep(v) {
  if (fadeFrom !== null && state.ready) { state.player.setVolume(fadeFrom); fadeFrom = null; }
  sleepChapter = v === "chapter" && state.ready ? chapterAt(state.player.getCurrentTime() || 0) : -1;
  if (v === "chapter" && sleepChapter < 0) v = 0; // no chapters here
  sleep = v;
  sleepAt = typeof v === "number" && v ? Date.now() + v * 60000 : 0;
  osd(!v ? "SLEEP TIMER OFF" : v === "chapter" ? "SLEEP AT END OF CHAPTER" : `SLEEP IN ${v} MIN`);
  showSleep();
}
function showSleep() {
  let text = ""; // just the moon while it's off
  if (sleep === "chapter") text = "CH END";
  else if (sleep) {
    const s = Math.max(0, Math.ceil((sleepAt - Date.now()) / 1000));
    text = `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ":" + String(Math.floor(s / 60) % 60).padStart(2, "0") : Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  $("sleep").querySelector(".lbl").textContent = text;
  $("sleep").classList.toggle("on", !!sleep);
}
function sleepNow() {
  state.player.pauseVideo();
  if (fadeFrom !== null) { state.player.setVolume(fadeFrom); fadeFrom = null; }
  sleep = 0; sleepAt = 0; sleepChapter = -1;
  osd("SLEEP TIMER · PAUSED");
  toast("Paused by the sleep timer.", null);
  showSleep();
}
setInterval(() => {
  if (!sleep || !state.ready) return;
  if (sleep === "chapter") {
    if (playing() && chapterAt(state.player.getCurrentTime() || 0) !== sleepChapter) sleepNow();
    return;
  }
  const left = sleepAt - Date.now();
  if (left <= 0) { sleepNow(); return; }
  if (left < 20000 && playing()) { // fade the sound out over the last 20 s
    if (fadeFrom === null) fadeFrom = state.player.getVolume();
    state.player.setVolume(Math.round(fadeFrom * left / 20000));
  }
  showSleep();
}, 1000);
$("sleep").insertAdjacentHTML("afterbegin", icon("moon"));
$("sleep").onclick = () => {
  press("sleep");
  const i = SLEEP.indexOf(sleep); // a custom time steps on to OFF
  setSleep(SLEEP[i < 0 ? 0 : (i + 1) % SLEEP.length]);
};
$("sleep").oncontextmenu = (e) => {
  e.preventDefault();
  const menu = $("sleep-menu");
  menu.hidden = !menu.hidden;
  if (!menu.hidden) { $("sleep-min").value = typeof sleep === "number" && sleep ? sleep : 45; $("sleep-min").select(); }
};
$("sleep-menu").onsubmit = (e) => {
  e.preventDefault();
  const m = Math.round(+$("sleep-min").value);
  $("sleep-menu").hidden = true;
  if (m > 0) setSleep(m);
};
document.addEventListener("click", (e) => { if (!$("sleep-menu").hidden && !e.target.closest(".skip-wrap #sleep-menu")) $("sleep-menu").hidden = true; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("sleep-menu").hidden = true; });

// ---------- ? : every key and right-click in one list ----------
const help = $("help");
function showHelp() { if (!help.open) help.showModal(); }
$("help-key").onclick = showHelp;
help.addEventListener("click", (e) => { if (e.target === help) help.close(); }); // a click outside the box
document.addEventListener("keydown", (e) => {
  if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey || e.target.closest("select, input, textarea")) return;
  e.preventDefault();
  if (help.open) help.close(); else showHelp();
});

// ---------- chat options: timestamps, flairs, text size, which side ----------
// From the ⚙ beside the CHAT and CHAPTERS tabs; saved in this browser.
const CHAT_OPTS = [["time", "TIMESTAMPS", true], ["flair", "FLAIRS", true], ["emote", "EMOTES AS PICTURES", true]];
let chatOpts = {};
try { chatOpts = JSON.parse(localStorage.getItem("dvr:chat") || "{}"); } catch { /* fine */ }
function applyChatOpts() {
  const lines = $("lines");
  for (const [k, , on] of CHAT_OPTS) lines.classList.toggle(`no-${k}`, !(chatOpts[k] ?? on));
  lines.dataset.size = chatOpts.size || "m";
  document.body.classList.toggle("chat-left", chatOpts.side === "left");
  $("chat-menu").querySelectorAll("input[data-opt]").forEach((c) => (c.checked = chatOpts[c.dataset.opt] ?? true));
  $("chat-menu").querySelectorAll("button[data-size]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.size === (chatOpts.size || "m")));
  $("chat-menu").querySelectorAll("button[data-side]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.side === (chatOpts.side || "right")));
  try { localStorage.setItem("dvr:chat", JSON.stringify(chatOpts)); } catch { /* fine */ }
}
(() => {
  const menu = $("chat-menu");
  menu.innerHTML = `<p class="h">CHAT</p><div class="opts"></div><div class="sizes"><span>TEXT</span></div><div class="sizes sides"><span>SIDE</span></div>`;
  for (const [k, label] of CHAT_OPTS) {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" data-opt="${k}">`;
    l.append(label);
    l.querySelector("input").onchange = (e) => { chatOpts[k] = e.target.checked; applyChatOpts(); };
    menu.querySelector(".opts").append(l);
  }
  [["s", "SMALL"], ["m", "MEDIUM"], ["l", "LARGE"]].forEach(([k, label]) => {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.size = k; b.textContent = label;
    b.onclick = () => { chatOpts.size = k; applyChatOpts(); };
    menu.querySelector(".sizes").append(b);
  });
  [["left", "LEFT"], ["right", "RIGHT"]].forEach(([k, label]) => { // which side of the video chat sits on (wide screens and sideways phones)
    const b = document.createElement("button");
    b.type = "button"; b.dataset.side = k; b.textContent = label;
    b.onclick = () => { chatOpts.side = k; applyChatOpts(); };
    menu.querySelector(".sides").append(b);
  });
  $("chat-opts").onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; $("chat-opts").setAttribute("aria-expanded", !menu.hidden); };
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest("#chat-menu")) { menu.hidden = true; $("chat-opts").setAttribute("aria-expanded", false); } });
  applyChatOpts();
})();

// ---------- screenshot (Kick recordings: they play in our own <video>; YouTube's embed can't be read) ----------
// Click or S copies the frame as a picture; right click saves it as a PNG named for the channel and moment.
function shotName() {
  const t = state.player.getCurrentTime(), at = state.vod.start ? state.vod.start + t : null;
  const who = state.vod.viaKick ? "destiny" : ((state.vod.title || "").split(": ")[0] || "kick").replace(/[^\w-]+/g, "_").slice(0, 40);
  if (!at) return `${who}-${linkTime(t)}.png`;
  const p = zoneParts(at, prefZone());
  return `${who}-${p.y}-${pad2(p.m)}-${pad2(p.d)}-${pad2(p.h)}${pad2(p.mi)}${pad2(p.s)}.png`;
}
function frameBlob() {
  const v = state.player && state.player.v;
  if (!v || !v.videoWidth) return Promise.reject(new Error("no frame yet"));
  const c = document.createElement("canvas");
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext("2d").drawImage(v, 0, 0);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("no picture"))), "image/png"));
}
function save(blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = shotName();
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  flash("Screenshot saved"); osd("SCREENSHOT SAVED");
}
async function shot(toFile) {
  if (!state.ready) return;
  if (!state.player.v || !state.player.v.videoWidth) { osd("NO FRAME YET"); return; }
  const blob = frameBlob(); // handed to the clipboard unfinished: Safari wants it within the click
  try {
    if (toFile || !window.ClipboardItem || !navigator.clipboard?.write) { save(await blob); return; }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    flash("Frame copied"); osd("FRAME COPIED");
  } catch {
    try { save(await blob); } catch { osd("NO FRAME YET"); }
  }
}
$("shot").innerHTML = icon("camera");
$("shot").onclick = () => shot(false);
$("shot").oncontextmenu = (e) => { e.preventDefault(); press("shot"); shot(true); };
