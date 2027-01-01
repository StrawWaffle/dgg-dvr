// The activity strip: chat messages per minute as dots, chapters along the top in their LWOD kinds'
// colours with their starts white (amber where the transcript search found its words), the playhead
// in red, a dotted column where the upload joins two of Kick's recordings of a stream it saved in pieces. Click to jump (near a chapter mark: to its start).
import type { ChatMessage } from "../lib/types";
import { $, pageZoom } from "../ui/dom";
import { VFD, paintDots } from "../ui/display";
import { shown, state, vod, video } from "./state";
import { chapterAt, isFast, isSkipped, snapTime } from "./chapters";
import { destinyRecording } from "./kick";
import { kickMap } from "../lib/sync";
import { bucketOf } from "../lib/tapes";
import { boardFrame, type Board } from "../lib/boards";
import { kindColor, kindOf } from "../lib/kinds";
import { SLOT } from "../lib/moments";
import { emotesPicked, emoteUsers } from "./moments";
import { clipSpan } from "./cliplink";

const HEAT_PITCH = 3, HEAT_ROWS = 8;
let heat: HTMLCanvasElement;

export function addToHeat(list: ChatMessage[]): void {
  for (const m of list) {
    if (m.event) continue; // messages only
    const k = Math.floor(video(m.ts) / 60);
    if (k >= 0 && k < state.minutes.length) state.minutes[k]!++;
  }
}

export function resetHeat(): void {
  if (!state.vod) return;
  state.minutes = new Array<number>(Math.ceil(state.vod.duration / 60)).fill(0);
  for (const list of state.pieces.values()) if (Array.isArray(list)) addToHeat(list);
}

// While emotes are picked (moments.ts) the strip counts the people using them, per SLOT of video.
let users: number[] | null = null;
/** The emotes picked, or the chat they're counted in, changed. */
export function redrawStrip(): void {
  const n = state.vod ? Math.ceil(state.vod.duration / SLOT) : 0;
  users = emotesPicked().length ? Array.from({ length: n }, (_, i) => emoteUsers(i * SLOT)) : null;
}

export function drawHeat(t: number): void {
  const v = vod(), d = v.duration, mins = users ?? state.minutes, unit = users ? SLOT : 60;
  const width = Math.max(1, Math.floor(heat.parentElement!.clientWidth / HEAT_PITCH));
  const per = d / width, level = new Array<number>(width).fill(0), marks = new Set<number>();
  for (let x = 0; x < width; x++) {
    const a = Math.floor((x * per) / unit), b = Math.max(a + 1, Math.ceil(((x + 1) * per) / unit));
    for (let k = a; k < b && k < mins.length; k++) level[x] = Math.max(level[x]!, mins[k]!);
  }
  const max = Math.max(1, ...level);
  for (const [c] of v.chapters) marks.add(Math.floor(c / per));
  const said = new Set<number>(); // where the transcript search found the words: amber
  if (state.said.id === v.id) for (const m of state.said.minutes) said.add(Math.floor((m * 60) / per));
  const head = Math.floor(t / per);
  const clip = clipSpan(); // a link to a part: the rest of the tape dims
  const edges = clip ? [Math.floor(clip.a / per), Math.floor(clip.b / per)] : []; // IN and OUT: amber, top to bottom
  const out = (x: number) => !!clip && ((x + 1) * per < clip.a || x * per > clip.b);
  // Where Kick saved the stream in pieces and the upload joins them: a dotted column, top to bottom,
  // with the chat dots on each side left out.
  const joins = new Set((v.joins ?? []).map(([a]) => Math.floor(a / per)));
  // The top row in each chapter's LWOD colour, its start white.
  const kinds = v.chapters.length ? level.map((_, x) => { const i = chapterAt((x + 0.5) * per); return i < 0 ? VFD.markDim : kindColor(kindOf(v.chapters[i]![1])); }) : [];
  const skipped = v.chapters.length ? level.map((_, x) => { const i = chapterAt((x + 0.5) * per); return i < 0 ? "" : isSkipped(i) ? "skip" : isFast(i) ? "fast" : ""; }) : [];
  paintDots(heat, HEAT_ROWS, HEAT_PITCH, (x, y) => {
    if (x === head) return VFD.head; // the playhead: red, the one dot that moves
    if (edges.includes(x)) return VFD.amber;
    if (joins.has(x)) return y % 2 ? VFD.dim : VFD.mark;
    if (y > 0 && (joins.has(x - 1) || joins.has(x + 1))) return VFD.dim; // a dark column each side: a break
    if (y === 0) return said.has(x) ? VFD.amber : marks.has(x) ? VFD.mark : kinds[x] ?? VFD.markDim; // chapter starts: white
    const on = Math.ceil(Math.sqrt(level[x]! / max) * (HEAT_ROWS - 1));
    return HEAT_ROWS - y <= on ? (out(x) || skipped[x] === "skip" ? VFD.skip : skipped[x] === "fast" ? VFD.fast : VFD.lit) : VFD.dim; // chapters you skip: dimmer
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
    const mine = emotesPicked();
    const count = mine.length ? `${emoteUsers(s)} using ${mine.join(", ")}` : `${state.minutes[Math.floor(s / 60)] || 0} msgs/min`;
    const i = chapterAt(s);
    // Near a join (within two columns of the strip): say so, and which recording comes next.
    const near = HEAT_PITCH * 2 / heat.clientWidth * vod().duration;
    const j = (state.vod.joins ?? []).findIndex(([a]) => Math.abs(a - s) <= near);
    const join = j < 0 ? "" : ` · KICK'S RECORDING ${j + 2} STARTS HERE, ${state.vod.joins![j]![1]} S OF THE STREAM MISSING`;
    tip.replaceChildren(preview(s), `${shown(s)} · ${count}${ch ? " · " + ch[1] : ""}${i >= 0 && isSkipped(i) ? " · SKIPPED" : i >= 0 && isFast(i) ? " · FAST" : ""}${join}`);
    tip.style.left = Math.min(Math.max((e.clientX - heat.getBoundingClientRect().left) / pageZoom(), 140), heat.clientWidth - 140) + "px";
    tip.hidden = false;
  });
  $("strip").addEventListener("mouseleave", hideTip);
}
/** The strip's tooltip for a mark over it (moments.ts), at its moment s. */
export function showTip(s: number, text: string): void {
  const tip = $("tip"), w = heat.clientWidth;
  tip.replaceChildren(preview(s), text);
  tip.hidden = false;
  const half = Math.min(w / 2, tip.offsetWidth / 2);
  tip.style.left = Math.min(Math.max((s / vod().duration) * w, half), w - half) + "px";
}
export function hideTip(): void { $("tip").hidden = true; }

// ---------- a frame of the moment hovered ----------
// Kick keeps preview frames of each recording beside its video, one a minute, 250 to a sheet of 5 by
// 50 tiles of 180x101 (WebP, about 1 MB a sheet, any site may load them): .../media/thumbnails/
// thumbnail-sheet-<n>.webp next to .../media/hls/master.m3u8. A Kick tape uses its own; one of
// Destiny's YouTube uploads uses Kick's copy while Kick keeps it, matched by the time of day (as
// SOURCE plays it). Other YouTube uploads use YouTube's own storyboards (data/boards, one frame
// every few seconds, 160x90; lib/boards.ts). A sheet loads the first time a moment in it is hovered.
const TILE_W = 180, TILE_H = 101, COLS = 5, PER_SHEET = 250;
const sheets = new Map<string, "loading" | "ok" | "bad">();
let pic: HTMLDivElement | null = null, hovered = "";

// The storyboards of a bucket of uploads, fetched the first time one of them is hovered.
const boards = new Map<number, Record<string, Board> | "loading">();
function boardOfTape(id: string): Board | null {
  const n = bucketOf(id), got = boards.get(n);
  if (got === "loading") return null;
  if (!got) {
    boards.set(n, "loading");
    fetch(`data/boards/${n}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((b: Record<string, Board>) => boards.set(n, b));
    return null;
  }
  return got[id] ?? null;
}

type Frame = { url: string; x: number; y: number; w: number; h: number };
function frameOf(s: number): Frame | null {
  const v = state.vod;
  if (!v) return null;
  let src = v.kick, k = s;
  if (!src) {
    const rec = v.viaKick ?? destinyRecording(v);
    const board = !rec || !v.start ? (v.custom ? null : boardOfTape(v.id)) : null;
    if (board) return boardFrame(board, s, v.duration);
    if (!rec || !v.start) return null;
    const at = kickMap({ start: v.start, duration: v.duration, fixes: v.fixes, joins: v.joins }, rec.parts).at(s);
    src = rec.parts[at.i]!.src; k = at.k;
  }
  if (!src || !/\/media\/hls\//.test(src) || !(k >= 0)) return null;
  const f = Math.floor(k / 60), n = f % PER_SHEET;
  return { url: src.replace(/\/media\/hls\/.*$/, `/media/thumbnails/thumbnail-sheet-${Math.floor(f / PER_SHEET)}.webp`), x: (n % COLS) * TILE_W, y: Math.floor(n / COLS) * TILE_H, w: TILE_W, h: TILE_H };
}

/** A frame of the moment s, for a tooltip (also theatre mode's timeline), or "" when there is none. */
export function preview(s: number): HTMLElement | string {
  const f = frameOf(s);
  if (!f || sheets.get(f.url) === "bad") return "";
  pic ??= Object.assign(document.createElement("div"), { className: "pic" });
  hovered = f.url;
  const st = sheets.get(f.url);
  if (!st) {
    sheets.set(f.url, "loading");
    const img = new Image();
    img.onload = () => { sheets.set(f.url, "ok"); if (hovered === f.url && pic) pic.style.backgroundImage = `url("${f.url}")`; };
    img.onerror = () => { sheets.set(f.url, "bad"); if (hovered === f.url) pic?.remove(); };
    img.src = f.url;
  }
  pic.style.backgroundImage = sheets.get(f.url) === "ok" ? `url("${f.url}")` : "none";
  pic.style.backgroundPosition = `-${f.x}px -${f.y}px`;
  pic.style.width = f.w + "px"; pic.style.height = f.h + "px";
  return pic;
}
