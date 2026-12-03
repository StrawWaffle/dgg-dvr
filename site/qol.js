"use strict";
// Small conveniences on the deck: a speed key that cycles, and a sleep timer.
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
// Each press steps OFF, 15, 30, 60 min, END OF CHAPTER, OFF. The last 20 s fade the sound
// out, then the video pauses and the volume comes back for next time.
const SLEEP = [0, 15, 30, 60, "chapter"];
let sleepStep = 0, sleepAt = 0, sleepChapter = -1, fadeFrom = null;
function setSleep(step) {
  sleepStep = step % SLEEP.length;
  const v = SLEEP[sleepStep];
  if (fadeFrom !== null && state.ready) { state.player.setVolume(fadeFrom); fadeFrom = null; }
  sleepAt = typeof v === "number" && v ? Date.now() + v * 60000 : 0;
  sleepChapter = v === "chapter" && state.ready ? chapterAt(state.player.getCurrentTime() || 0) : -1;
  if (v === "chapter" && sleepChapter < 0) { setSleep(sleepStep + 1); return; } // no chapters here: skip that step
  osd(!v ? "SLEEP TIMER OFF" : v === "chapter" ? "SLEEP AT END OF CHAPTER" : `SLEEP IN ${v} MIN`);
  showSleep();
}
function showSleep() {
  const b = $("sleep"), v = SLEEP[sleepStep];
  let text = "SLEEP";
  if (v === "chapter") text = "SLEEP: CH END";
  else if (v) {
    const s = Math.max(0, Math.ceil((sleepAt - Date.now()) / 1000));
    text = `SLEEP ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  b.querySelector(".lbl").textContent = text;
  b.classList.toggle("on", !!v);
}
function sleepNow() {
  state.player.pauseVideo();
  if (fadeFrom !== null) { state.player.setVolume(fadeFrom); fadeFrom = null; }
  sleepStep = 0; sleepAt = 0; sleepChapter = -1;
  osd("SLEEP TIMER · PAUSED");
  toast("Paused by the sleep timer.", null);
  showSleep();
}
setInterval(() => {
  if (!SLEEP[sleepStep] || !state.ready) return;
  if (SLEEP[sleepStep] === "chapter") {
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
$("sleep").onclick = () => { press("sleep"); setSleep(sleepStep + 1); };
