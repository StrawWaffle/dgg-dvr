// SAID beside the video: the stream's transcript (the lines the search uses, data/said/t/<id>/<hour>.txt,
// one per ~10 s), following playback. The playing line is marked and kept in view; scrolling the
// list stops that until BACK TO NOW. A click on a line plays from there. The tab shows only for
// tapes with a transcript: Destiny's YouTube uploads and Kick recordings (kick-<id>) alike. A video cut
// from streams has its own, with a line where it was cut.
import type { Line } from "../lib/query";
import { gapText, gaps } from "../lib/cuts";
import { fmt } from "../lib/time";
import { stamp } from "../lib/zones";
import { $ } from "../ui/dom";
import { state } from "./state";
import { setHasSaid, showSide, side } from "./chapters";

const said = () => import("../lib/said"); // loaded as a tape opens, to see whether it has a transcript
let lineAt: (list: Line[], t: number) => number = () => -1;
let lines: Line[] = [], rows: HTMLLIElement[] = []; // each line's
let forId = "", loading = "", nowAt = -1, follow = true, ownScroll = 0;

/** Called from open() for each new tape: is there a transcript? */
export async function saidOpened(): Promise<void> {
  const id = state.vod?.id ?? "";
  lines = []; forId = ""; loading = ""; nowAt = -1; follow = true;
  $("read-list").textContent = "";
  $("read-back").hidden = true;
  setHasSaid(false);
  if (!id) return;
  const t = await (await said()).transcriptOf(id).catch(() => null);
  if (state.vod?.id !== id || !t) return;
  setHasSaid(true);
  if (side === "said") showSide("said"); // asked for before we knew
}

async function load(id: string) {
  loading = id;
  const lib = await said();
  lineAt = lib.lineAt;
  const t = await lib.transcriptOf(id).catch(() => null);
  let limited = false;
  const got = t ? (await Promise.all(Array.from({ length: t.hours }, (_, h) => lib.hour(id, h).catch((e) => { if (e instanceof lib.Refused) limited = true; return []; })))).flat() : [];
  if (state.vod?.id !== id) return;
  lines = got; forId = id; nowAt = -1; rows = [];
  const cuts = gaps(state.vod.cuts ?? []);
  const list = $("read-list"), frag = document.createDocumentFragment();
  lines.forEach((l, i) => {
    while (cuts.length && cuts[0]!.at <= l.t) {
      const cut = document.createElement("li");
      cut.className = "cut"; cut.textContent = gapText(cuts.shift()!, (ts) => stamp(ts).slice(0, 10)); frag.append(cut);
    }
    const li = document.createElement("li"), b = document.createElement("button");
    b.type = "button"; b.dataset.i = String(i);
    const ts = document.createElement("span"); ts.className = "t"; ts.textContent = fmt(l.t);
    const x = document.createElement("span"); x.className = "x"; x.textContent = l.text;
    b.append(ts, x); li.append(b); frag.append(li); rows.push(li);
  });
  list.replaceChildren(frag);
  if (!lines.length) {
    const li = document.createElement("li"); li.className = "none";
    li.textContent = limited ? "Transcripts of only so many streams an hour can be read here. Try again later." : "Couldn't load the transcript.";
    list.append(li);
  }
}

function scrollTo(li: Element, first: boolean) {
  const list = $("read-list");
  ownScroll = performance.now();
  const top = (li as HTMLElement).offsetTop - list.clientHeight / 2 + (li as HTMLElement).offsetHeight / 2;
  list.scrollTo({ top, behavior: first || Math.abs(top - list.scrollTop) > list.clientHeight ? "auto" : "smooth" });
}

/** From tick(): mark the playing line, and keep it in view while following. */
export function saidTick(t: number): void {
  const panel = $("read-panel");
  if (panel.hidden || !state.vod) return;
  if (forId !== state.vod.id) { if (loading !== state.vod.id) void load(state.vod.id); return; }
  const i = lineAt(lines, t);
  const list = $("read-list");
  if (i !== nowAt) {
    const first = nowAt === -1;
    list.querySelector("li.now")?.classList.remove("now");
    const li = rows[i];
    li?.classList.add("now");
    nowAt = i;
    if (li && follow) scrollTo(li, first);
  }
}

export function initSaid(): void {
  const list = $("read-list"), back = $("read-back");
  $("ptab-said").onclick = () => { follow = true; back.hidden = true; nowAt = -1; showSide("said"); };
  list.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button[data-i]");
    if (!b || !state.ready) return;
    follow = true; back.hidden = true;
    state.player!.seekTo(lines[+b.dataset.i!]!.t, true);
  });
  // Scrolling by hand (not ours: those come within a moment of scrollTo) stops following.
  const stop = () => { if (follow) { follow = false; back.hidden = false; } };
  list.addEventListener("wheel", stop, { passive: true });
  list.addEventListener("touchmove", stop, { passive: true });
  list.addEventListener("scroll", () => { if (performance.now() - ownScroll > 800) stop(); }, { passive: true });
  back.onclick = () => {
    follow = true; back.hidden = true;
    const li = rows[nowAt];
    if (li) scrollTo(li, false);
  };
}
