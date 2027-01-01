// Small conveniences on the deck: speed keys, a sleep timer, the keys list, chat
// options, and screenshots.
import { linkTime, pad2 } from "../lib/time";
import { prefZone, zoneParts } from "../lib/zones";
import { $, store, stored } from "../ui/dom";
import { route } from "../ui/nav";
import { now, playing, state, vod } from "./state";
import { flash, osd, press } from "./deck";
import { chapterAt, rates, stepRate, toast } from "./chapters";
import { kickPlayer } from "./kick";
import { themeSwitch } from "../ui/theme";
import { streamTime } from "../lib/sync";

// ---------- speed: − and + step through what the player offers; the speed itself opens them all ----------
// The menu lists every speed the player offers, and on Kick and the clock has a box for any speed
// from 0.25x to 4x (browsers mute the sound past 4x). YouTube's embed rounds to its own list.
const CUSTOM_MIN = 0.25, CUSTOM_MAX = 4;
const anySpeed = (): boolean => !!(state.player?.isKick || state.player?.isClock);
function openSpeedMenu(menu: HTMLFormElement, input: HTMLInputElement) {
  const r = state.player!.getPlaybackRate(), box = menu.querySelector(".presets")!;
  box.replaceChildren(...rates().map((x) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = `${x}×`; b.setAttribute("aria-pressed", String(x === r));
    b.onclick = () => { state.player!.setPlaybackRate(x); closeSpeedMenu(); };
    return b;
  }));
  const any = anySpeed();
  menu.querySelectorAll<HTMLElement>(".custom").forEach((el) => (el.hidden = !any));
  input.required = any;
  $("speed-note").textContent = any ? `Type any speed from ${CUSTOM_MIN}× to ${CUSTOM_MAX}×.` : "YouTube's player offers only these speeds.";
  menu.hidden = false; $("speed").setAttribute("aria-expanded", "true");
  if (any) { input.value = String(r); input.select(); }
}
function closeSpeedMenu() { $("speed-menu").hidden = true; $("speed").setAttribute("aria-expanded", "false"); }
/** Called by chapters.ts whenever the speed changes. */
export function showSpeedKey(r: number, fast: boolean): void {
  $("speed").textContent = `${r}×`;
  $("speed").classList.toggle("on", r !== 1);
  $("speed").classList.toggle("fast", !!fast);
}

// ---------- sleep timer ----------
// A click steps OFF, 15, 30, 60 min, END OF CHAPTER, OFF; a right click asks for any number of
// minutes. The last 20 s fade the sound out, then the video pauses and the volume comes back.
type Sleep = number | "chapter";
const SLEEP: Sleep[] = [0, 15, 30, 60, "chapter"];
let sleep: Sleep = 0, sleepAt = 0, sleepChapter = -1, fadeFrom: number | null = null; // sleep: 0, minutes, or "chapter"
function setSleep(v: Sleep) {
  if (fadeFrom !== null && state.ready) { state.player!.setVolume(fadeFrom); fadeFrom = null; }
  sleepChapter = v === "chapter" && state.ready ? chapterAt(now()) : -1;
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
    text = `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ":" + pad2(Math.floor(s / 60) % 60) : Math.floor(s / 60)}:${pad2(s % 60)}`;
  }
  $("sleep").querySelector(".lbl")!.textContent = text;
  $("sleep").classList.toggle("on", !!sleep);
}
function sleepNow() {
  state.player!.pauseVideo();
  if (fadeFrom !== null) { state.player!.setVolume(fadeFrom); fadeFrom = null; }
  sleep = 0; sleepAt = 0; sleepChapter = -1;
  osd("SLEEP TIMER · PAUSED");
  toast("Paused by the sleep timer.", null);
  showSleep();
}
function sleepTick() {
  if (!sleep || !state.ready) return;
  if (sleep === "chapter") {
    if (playing() && chapterAt(now()) !== sleepChapter) sleepNow();
    return;
  }
  const left = sleepAt - Date.now();
  if (left <= 0) { sleepNow(); return; }
  if (left < 20000 && playing()) { // fade the sound out over the last 20 s
    if (fadeFrom === null) fadeFrom = state.player!.getVolume();
    state.player!.setVolume(Math.round(fadeFrom * left / 20000));
  }
  showSleep();
}

// ---------- the screen ----------
// Stays on while a tape plays: a Kick recording (not every browser sees to it for those itself), or chat
// without video, where nothing else would. With only the sound it may go dark, as for music.
let awake: WakeLockSentinel | null = null, asking = false;
function awakeTick() {
  const p = state.player, want = !document.hidden && playing() && (!!p?.isClock || (!!p?.isKick && !kickPlayer()!.sound));
  if (want === (!!awake && !awake.released) || asking || !navigator.wakeLock) return;
  if (!want) { void awake!.release(); awake = null; return; }
  asking = true;
  navigator.wakeLock.request("screen").then((l) => { awake = l; }, () => { /* low battery: the phone says no */ }).finally(() => { asking = false; });
}

// ---------- chat options: timestamps, flairs, text size, which side ----------
// From the ⚙ beside the CHAT and CHAPTERS tabs; saved in this browser.
const CHAT_OPTS = [["time", "TIMESTAMPS", true], ["flair", "FLAIRS", true], ["emote", "EMOTES AS PICTURES", true],
  ["nsfw", "MESSAGES MARKED NSFW", true], ["nsfl", "MESSAGES MARKED NSFL", true],
  ["moments", "POLLS, NUKES, TTS CARDS", true], ["events", "DEATHS, SUBS, DONATIONS", true], ["mods", "MUTES AND BANS", true]] as const; // off: those messages hide (chat.ts marks them)
let chatOpts: Record<string, unknown> & { size?: string; side?: string } = {};
function applyChatOpts() {
  const lines = $("lines");
  for (const [k, , on] of CHAT_OPTS) lines.classList.toggle(`no-${k}`, !(chatOpts[k] ?? on));
  lines.dataset.size = chatOpts.size || "m";
  document.body.classList.toggle("chat-left", chatOpts.side === "left");
  const menu = $("chat-menu");
  menu.querySelectorAll<HTMLInputElement>("input[data-opt]").forEach((c) => (c.checked = (chatOpts[c.dataset.opt!] ?? true) as boolean));
  menu.querySelectorAll<HTMLElement>("button[data-size]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.size === (chatOpts.size || "m"))));
  menu.querySelectorAll<HTMLElement>("button[data-side]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.side === (chatOpts.side || "right"))));
  store("dvr:chat", chatOpts);
}

// ---------- screenshot (Kick recordings: they play in our own <video>; YouTube's embed can't be read) ----------
// Click or S copies the frame as a picture; right click saves it as a PNG named for the channel and moment.
/** The file name for a frame or clip at t: the channel and the moment, in the viewer's zone. */
export function momentName(t: number, ext: string, untimed: string): string {
  const v = vod(), at = v.start ? v.start + streamTime(v.joins, t) : null;
  const who = v.viaKick ? "destiny" : ((v.title || "").split(": ")[0] || "kick").replace(/[^\w-]+/g, "_").slice(0, 40);
  if (!at) return `${who}-${untimed}${ext}`;
  const p = zoneParts(at, prefZone());
  return `${who}-${p.y}-${pad2(p.m)}-${pad2(p.d)}-${pad2(p.h)}${pad2(p.mi)}${pad2(p.s)}${ext}`;
}
function frameBlob(): Promise<Blob> {
  const v = kickPlayer()?.v;
  if (!v || !v.videoWidth) return Promise.reject(new Error("no frame yet"));
  const c = document.createElement("canvas");
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext("2d")!.drawImage(v, 0, 0);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("no picture"))), "image/png"));
}
function save(blob: Blob) {
  const a = document.createElement("a");
  const t = now();
  a.href = URL.createObjectURL(blob); a.download = momentName(t, ".png", linkTime(t));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  flash("Screenshot saved"); osd("SCREENSHOT SAVED");
}
export async function shot(toFile: boolean): Promise<void> {
  if (!state.ready) return;
  const k = kickPlayer(), v = k?.v;
  if (!v || !v.videoWidth || k.sound) { osd(k?.sound ? "AUDIO ONLY: NO PICTURE" : "NO FRAME YET"); return; }
  const blob = frameBlob(); // handed to the clipboard unfinished: Safari wants it within the click
  try {
    if (toFile || !window.ClipboardItem || !navigator.clipboard?.write) { save(await blob); return; }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    flash("Frame copied"); osd("FRAME COPIED");
  } catch {
    try { save(await blob); } catch { osd("NO FRAME YET"); }
  }
}

export function initQol(): void {
  const speed = $("speed");
  const speedMenu = $<HTMLFormElement>("speed-menu"), speedIn = $<HTMLInputElement>("speed-custom");
  speed.onclick = (e) => {
    e.stopPropagation(); // the page's click-outside would close it straight away
    if (!state.ready) return;
    if (speedMenu.hidden) openSpeedMenu(speedMenu, speedIn); else closeSpeedMenu();
  };
  speed.oncontextmenu = (e) => { e.preventDefault(); if (state.ready) { press("speed"); state.player!.setPlaybackRate(1); } };
  for (const [id, dir] of [["speed-down", -1], ["speed-up", 1]] as const) $(id).onclick = () => { press(id); stepRate(dir); };
  speedMenu.onsubmit = (e) => {
    e.preventDefault();
    const v = Math.round(+speedIn.value * 100) / 100;
    closeSpeedMenu();
    if (v > 0 && state.ready) state.player!.setPlaybackRate(Math.min(CUSTOM_MAX, Math.max(CUSTOM_MIN, v)));
  };
  document.addEventListener("click", (e) => { if (!speedMenu.hidden && !(e.target as Element).closest("#speed-menu")) closeSpeedMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !speedMenu.hidden) { closeSpeedMenu(); speed.focus(); } });

  setInterval(() => { sleepTick(); awakeTick(); }, 1000);
  const sleepKey = $("sleep"), sleepMenu = $<HTMLFormElement>("sleep-menu"), sleepMin = $<HTMLInputElement>("sleep-min");
  sleepKey.onclick = () => {
    press("sleep");
    const i = SLEEP.indexOf(sleep); // a custom time steps on to OFF
    setSleep(SLEEP[i < 0 ? 0 : (i + 1) % SLEEP.length]!);
  };
  sleepKey.oncontextmenu = (e) => {
    e.preventDefault();
    sleepMenu.hidden = !sleepMenu.hidden;
    if (!sleepMenu.hidden) { sleepMin.value = String(typeof sleep === "number" && sleep ? sleep : 45); sleepMin.select(); }
  };
  sleepMenu.onsubmit = (e) => {
    e.preventDefault();
    const m = Math.round(+sleepMin.value);
    sleepMenu.hidden = true;
    if (m > 0) setSleep(m);
  };
  document.addEventListener("click", (e) => { if (!sleepMenu.hidden && !(e.target as Element).closest(".skip-wrap #sleep-menu")) sleepMenu.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") sleepMenu.hidden = true; });

  // ? : every key and right-click in one list
  const help = $<HTMLDialogElement>("help");
  const showHelp = () => { if (!help.open) help.showModal(); };
  $("help-key").onclick = showHelp;
  help.addEventListener("click", (e) => { if (e.target === help) help.close(); }); // a click outside the box
  document.addEventListener("keydown", (e) => {
    if (e.key !== "?" || route() !== "player" || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest("select, input, textarea")) return;
    e.preventDefault();
    if (help.open) help.close(); else showHelp();
  });

  chatOpts = stored("dvr:chat", {});
  const menu = $("chat-menu");
  menu.innerHTML = `<p class="h">CHAT</p><div class="opts"></div><div class="sizes"><span>TEXT</span></div><div class="sizes sides"><span>SIDE</span></div><div class="sizes themes"><span>THEME</span></div>`;
  for (const [k, label] of CHAT_OPTS) {
    const l = document.createElement("label");
    l.innerHTML = `<input type="checkbox" data-opt="${k}">`;
    l.append(label);
    l.querySelector("input")!.onchange = (e) => { chatOpts[k] = (e.target as HTMLInputElement).checked; applyChatOpts(); };
    menu.querySelector(".opts")!.append(l);
  }
  for (const [k, label] of [["s", "SMALL"], ["m", "MEDIUM"], ["l", "LARGE"]]) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.size = k; b.textContent = label!;
    b.onclick = () => { chatOpts.size = k; applyChatOpts(); };
    menu.querySelector(".sizes")!.append(b);
  }
  for (const [k, label] of [["left", "LEFT"], ["right", "RIGHT"]]) { // which side of the video chat sits on (wide screens and sideways phones)
    const b = document.createElement("button");
    b.type = "button"; b.dataset.side = k; b.textContent = label!;
    b.onclick = () => { chatOpts.side = k; applyChatOpts(); };
    menu.querySelector(".sides")!.append(b);
  }
  menu.querySelector(".themes")!.append(themeSwitch());
  const opts = $("chat-opts");
  opts.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; opts.setAttribute("aria-expanded", String(!menu.hidden)); };
  document.addEventListener("click", (e) => { if (!menu.hidden && !(e.target as Element).closest("#chat-menu")) { menu.hidden = true; opts.setAttribute("aria-expanded", "false"); } });
  applyChatOpts();

  const shotKey = $("shot");
  shotKey.onclick = () => shot(false);
  shotKey.oncontextmenu = (e) => { e.preventDefault(); press("shot"); shot(true); };
}
