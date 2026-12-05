// The activity strip: chat messages per minute as dots, chapter starts along the top (amber where
// the transcript search found its words), the playhead in red. Click to jump (near a chapter mark: to its start).
import type { ChatMessage } from "../lib/types";
import { fmt } from "../lib/time";
import { $, pageZoom } from "../ui/dom";
import { VFD, paintDots } from "../ui/display";
import { state, vod, video } from "./state";
import { chapterAt, isFast, isSkipped, snapTime } from "./chapters";

const HEAT_PITCH = 3, HEAT_ROWS = 8;
let heat: HTMLCanvasElement;

export function addToHeat(list: ChatMessage[]): void {
  for (const m of list) {
    const k = Math.floor(video(m.ts) / 60);
    if (k >= 0 && k < state.minutes.length) state.minutes[k]!++;
  }
}

export function resetHeat(): void {
  if (!state.vod) return;
  state.minutes = new Array<number>(Math.ceil(state.vod.duration / 60)).fill(0);
  for (const list of state.pieces.values()) if (Array.isArray(list)) addToHeat(list);
}

export function drawHeat(t: number): void {
  const v = vod(), d = v.duration, mins = state.minutes;
  const width = Math.max(1, Math.floor(heat.parentElement!.clientWidth / HEAT_PITCH));
  const per = d / width, level = new Array<number>(width).fill(0), marks = new Set<number>();
  for (let x = 0; x < width; x++) {
    const a = Math.floor((x * per) / 60), b = Math.max(a + 1, Math.ceil(((x + 1) * per) / 60));
    for (let k = a; k < b && k < mins.length; k++) level[x] = Math.max(level[x]!, mins[k]!);
  }
  const max = Math.max(1, ...level);
  for (const [c] of v.chapters) marks.add(Math.floor(c / per));
  const said = new Set<number>(); // where the transcript search found the words: amber
  if (state.said.id === v.id) for (const m of state.said.minutes) said.add(Math.floor((m * 60) / per));
  const head = Math.floor(t / per);
  const skipped = v.chapters.length ? level.map((_, x) => { const i = chapterAt((x + 0.5) * per); return i < 0 ? "" : isSkipped(i) ? "skip" : isFast(i) ? "fast" : ""; }) : [];
  paintDots(heat, HEAT_ROWS, HEAT_PITCH, (x, y) => {
    if (x === head) return VFD.head; // the playhead: red, the one dot that moves
    if (y === 0) return said.has(x) ? VFD.amber : marks.has(x) ? VFD.mark : VFD.markDim; // chapter starts: white
    const on = Math.ceil(Math.sqrt(level[x]! / max) * (HEAT_ROWS - 1));
    return HEAT_ROWS - y <= on ? (skipped[x] === "skip" ? VFD.skip : skipped[x] === "fast" ? VFD.fast : VFD.lit) : VFD.dim; // chapters you skip: dimmer
  });
}

export function initHeat(): void {
  heat = $<HTMLCanvasElement>("heat");
  const stripTime = (e: MouseEvent) => { const r = heat.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * vod().duration; };
  $("strip").addEventListener("click", (e) => { if (state.ready) state.player!.seekTo(snapTime(stripTime(e)), true); });
  $("strip").addEventListener("mousemove", (e) => {
    if (!state.vod) return;
    const s = stripTime(e), tip = $("tip");
    const ch = state.vod.chapters.filter(([c]) => c <= s).pop();
    const n = state.minutes[Math.floor(s / 60)] || 0;
    const i = chapterAt(s);
    tip.textContent = `${fmt(s)} · ${n} msgs/min${ch ? " · " + ch[1] : ""}${i >= 0 && isSkipped(i) ? " · SKIPPED" : i >= 0 && isFast(i) ? " · FAST" : ""}`;
    tip.style.left = Math.min(Math.max((e.clientX - heat.getBoundingClientRect().left) / pageZoom(), 140), heat.clientWidth - 140) + "px";
    tip.hidden = false;
  });
  $("strip").addEventListener("mouseleave", () => ($("tip").hidden = true));
}
