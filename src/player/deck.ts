// The deck's display: mode, counter and the chapter (or the tape's title) on the dot matrix, the
// on-screen messages over it, the status line under it, and keys that light up when pressed.
import { $ } from "../ui/dom";
import { Matrix, VFD, icon } from "../ui/display";
import { cleanTitle, fmt } from "../lib/time";
import { stamp } from "../lib/zones";
import type { Chapter } from "../lib/types";
import { now, onAir, shown, state, vod } from "./state";
import { kickExpiry } from "./kick";
import { askStart } from "./pasted";
import { chatAt } from "../ui/chatat";
import { theatreOn } from "./theatre";

let counter: Matrix, title: Matrix;
let shownMode: string | null = null;
let osdText = "", osdUntil = 0;
let tosdTimer: ReturnType<typeof setTimeout> | undefined;
let flashTimer: ReturnType<typeof setTimeout> | undefined, flashing = false;

export function initDeck(): void {
  counter = new Matrix($<HTMLCanvasElement>("counter"), 3, "right");
  title = new Matrix($<HTMLCanvasElement>("title"), 3);
}

export function drawDisplay(t: number): void {
  const ps = state.ready ? state.player!.getPlayerState() : -1;
  const mode = ps === 1 ? "play" : ps === 3 || ps === -1 ? "load" : "pause";
  if (mode !== shownMode) {
    shownMode = mode;
    $("mode").innerHTML = icon(mode) + (mode === "play" ? "PLAY" : mode === "load" ? "LOAD" : "PAUSE");
    $("play").innerHTML = icon(mode === "play" ? "pause" : "play");
  }
  const live = onAir();
  counter.set(!live ? shown(t) : live.to - t < 10 ? "LIVE" : `-${fmt(live.to - t)}`);
  $("emotes").hidden = !!vod().noChat;
  $("strip-box").hidden = !!live && live.to > 2 * 86400; // a stream that never ends: its strip would be mostly out of reach
  const chs = vod().chapters;
  let i = -1;
  chs.forEach(([c], j) => { if (c <= t) i = j; });
  const ch = chs[i];
  if (Date.now() < osdUntil) title.set(osdText, VFD.amber);
  else title.set(ch && !vod().film ? ch[1] : cleanTitle(vod().title));
  chapterInfo(chs, i, t);
}

// Beside the status line, how long the playing chapter has left; on the chapter keys, which chapter
// each goes to (as chapterJump in main.ts: back is this chapter's start, or the one before within 3 s of it).
let leftShown = "", keysFor = "";
function chapterInfo(chs: Chapter[], i: number, t: number) {
  const end = chs[i + 1]?.[0] ?? vod().duration;
  const film = vod().film;
  const left = film ? (film.run && t >= film.at && t < film.at + film.run ? `${fmt(film.at + film.run - t)} LEFT` : "")
    : i >= 0 && end > t ? `${fmt(end - t)} LEFT IN CHAPTER` : "";
  if (left !== leftShown) { leftShown = left; $("ch-left").textContent = left; }
  const back = i < 0 ? 0 : t - chs[i]![0] > 3 ? i : Math.max(0, i - 1);
  const key = `${vod().id}|${i}|${back}`;
  if (key === keysFor || !chs.length) return;
  keysFor = key;
  const name = (j: number) => chs[j]![1];
  const prev = i < 0 ? "Start of the stream" : back === i ? `Back to the start: ${name(i)}` : `Previous: ${name(back)}`;
  const next = i + 1 < chs.length ? `Next: ${name(i + 1)}` : "This is the last chapter";
  $("ch-prev").title = `${prev} (Shift+←) · right click: previous stream`;
  $("ch-next").title = `${next} (Shift+→) · right click: next stream`;
  $("ch-prev").setAttribute("aria-label", prev);
  $("ch-next").setAttribute("aria-label", next);
}

/** The on-screen display: a short amber message over the chapter title, like a VCR's. */
export function osd(text: string): void {
  osdText = text; osdUntil = Date.now() + 1500;
  if (state.vod) drawDisplay(now());
  // Theatre mode hides the display: the message shows over the video instead.
  const over = $("tosd");
  clearTimeout(tosdTimer);
  over.hidden = !theatreOn();
  if (theatreOn()) { over.textContent = text; tosdTimer = setTimeout(() => (over.hidden = true), 1500); }
}

/** A key lights up when it's pressed, by mouse or keyboard. */
const hits = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
export function press(id: string): void {
  const b = $(id);
  b.classList.add("hit");
  clearTimeout(hits.get(b));
  hits.set(b, setTimeout(() => b.classList.remove("hit"), 160));
}

/** A note in the status line for two seconds. */
export function flash(text: string): void {
  flashing = true; $("status").textContent = text.toUpperCase();
  clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashing = false; status(); }, 2000);
}

export function status(): void {
  const v = state.vod;
  if (!v || flashing) return;
  const el = $("status");
  if (v.clock) { // chat alone: its window, and GO TO for any other moment
    const name = `CHAT REPLAY · NO VIDEO${v.title ? " · " + v.title.toUpperCase() : ""}`;
    el.textContent = v.film ? `${name} · STARTED ${stamp(v.start! + v.film.at)}, ${v.film.own ? "SET BY HAND" : "BY DINKDONK'S LOG"}`
      : `${name} · ${stamp(v.start!)} TO ${stamp(v.start! + v.duration)}`;
    const b = document.createElement("button");
    b.type = "button"; b.className = "change"; b.textContent = "GO TO"; b.title = "Chat at another date and time";
    // Within this window it moves there; another moment opens anew.
    b.onclick = () => chatAt(v.start! + now(), (u) => {
      if (u < v.start! || u > v.start! + v.duration || !state.ready) return false;
      state.player!.seekTo(u - v.start!, true);
      return true;
    });
    el.append(" ", b);
  } else if (v.cuts) {
    el.textContent = "DESTINY'S YOUTUBE VIDEO · CHAT FROM THE MOMENTS IT SHOWS";
  } else if (v.custom) {
    const from = ({ youtube: "FROM YOUTUBE", kick: "FROM KICK", "kick-path": "FROM THE KICK LINK, TO THE MINUTE · SYNC WITH FIND" } as Record<string, string>)[v.startFrom ?? ""] || "SET BY HAND";
    const gone = v.kick ? kickExpiry(v.exp) : "";
    el.textContent = v.noChat ? "NO CHAT REPLAY" : v.start ? `STARTED ${stamp(v.start)} · ${from}${gone ? " · " + gone : ""}` : v.duration ? "WAITING FOR A START TIME" : "PRESS PLAY TO BEGIN";
    const b = document.createElement("button");
    b.type = "button"; b.className = "change"; b.textContent = v.noChat ? "ADD CHAT" : v.start ? "CHANGE" : "SET";
    b.onclick = askStart;
    if (v.start || v.noChat || v.duration) el.append(" ", b);
  } else {
    // Kick's own copy is timed by Kick whatever the upload's timing: chat follows its go-live exactly.
    const parts = v.viaKick && v.viaKick.parts.length > 1 ? ` (${v.viaKick.parts.length} RECORDINGS, ONE AFTER THE OTHER)` : "";
    el.textContent = v.viaKick ? `${v.date} · PLAYING KICK'S COPY${parts}, TIMED BY KICK · ${kickExpiry(v.viaKick.expires)}`
      : `${v.date} · ${({ kick: "TIMED BY KICK", screen: "TIMED FROM ON-SCREEN CHAT", live: "ROUGH TIMING FROM !LIVE · SYNC WITH FIND OR − +" } as Record<string, string>)[v.source] || "TIMED FROM CHAT"}`;
  }
}

export async function copy(text: string, done: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); flash(done); osd(done.toUpperCase()); } catch { prompt("Copy this link:", text); }
}
