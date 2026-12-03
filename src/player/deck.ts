// The deck's display: mode, counter and the chapter (or the tape's title) on the dot matrix, the
// on-screen messages over it, the status line under it, and keys that light up when pressed.
import { $ } from "../ui/dom";
import { Matrix, VFD, icon } from "../ui/display";
import { cleanTitle, fmt } from "../lib/time";
import { stamp } from "../lib/zones";
import { now, state, vod } from "./state";
import { kickExpiry } from "./kick";
import { askStart } from "./pasted";

let counter: Matrix, title: Matrix;
let shownMode: string | null = null;
let osdText = "", osdUntil = 0;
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
  counter.set(fmt(t));
  const ch = vod().chapters.filter(([c]) => c <= t).pop();
  if (Date.now() < osdUntil) title.set(osdText, VFD.amber);
  else title.set(ch ? ch[1] : cleanTitle(vod().title));
}

/** The on-screen display: a short amber message over the chapter title, like a VCR's. */
export function osd(text: string): void {
  osdText = text; osdUntil = Date.now() + 1500;
  if (state.vod) drawDisplay(now());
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
  if (v.custom) {
    const from = ({ youtube: "FROM YOUTUBE", kick: "FROM KICK", "kick-path": "FROM THE KICK LINK, TO THE MINUTE · SYNC WITH FIND" } as Record<string, string>)[v.startFrom ?? ""] || "SET BY HAND";
    const gone = v.kick ? kickExpiry(v.exp) : "";
    el.textContent = v.start ? `STARTED ${stamp(v.start)} · ${from}${gone ? " · " + gone : ""}` : "WAITING FOR A START TIME";
    const b = document.createElement("button");
    b.type = "button"; b.className = "change"; b.textContent = v.start ? "CHANGE" : "SET";
    b.onclick = askStart;
    el.append(" ", b);
  } else {
    // Kick's own copy is timed by Kick whatever the upload's timing: chat follows its go-live exactly.
    el.textContent = v.viaKick ? `${v.date} · PLAYING KICK'S COPY, TIMED BY KICK · ${kickExpiry(v.viaKick.expires)}`
      : `${v.date} · ${({ kick: "TIMED BY KICK", screen: "TIMED FROM ON-SCREEN CHAT", live: "ROUGH TIMING FROM !LIVE · SYNC WITH FIND OR − +" } as Record<string, string>)[v.source] || "TIMED FROM CHAT"}`;
  }
}

export async function copy(text: string, done: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); flash(done); osd(done.toUpperCase()); } catch { prompt("Copy this link:", text); }
}
