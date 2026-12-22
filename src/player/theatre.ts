// Theatre mode (t, or its key in the deck): the video and chat and nothing else. The top bar, the
// deck's display (title, counter, activity strip) and the credits go; under the video stays a thin
// timeline in the LWOD chapters' colours (as Glorp's Kick player draws Destiny's live chapters), what's
// ahead shaded. Pointing at it brings the row of keys up over the bottom of the video, with chat sync
// moved into it from the top bar. Wide windows only: on phones the deck already folds under the video.
// The choice stays in this browser.
import { $, pageZoom, store, stored } from "../ui/dom";
import { fmt } from "../lib/time";
import { kindColor, kindOf } from "../lib/kinds";
import { VFD } from "../ui/display";
import { now, state, vod } from "./state";
import { chapterAt } from "./chapters";
import { osd } from "./deck";
import { preview } from "./heat";

const wide = matchMedia("(min-width: 901px)");
let wanted = false, on = false;
let bar: HTMLElement, segs: HTMLElement, shade: HTMLElement, head: HTMLElement, tip: HTMLElement;
let drawn = "";
let peekTimer = 0;

export const theatreOn = () => on;

function apply() {
  const next = wanted && wide.matches;
  if (next === on) return;
  on = next;
  document.body.classList.toggle("theatre", on);
  const key = $("theatre");
  key.setAttribute("aria-pressed", String(on));
  key.title = on ? "Leave theatre mode (t)" : "Theatre mode: only the video and chat (t)";
  // Chat sync goes with the keys, so it can still be reached.
  const sync = $("sync");
  if (on) $("keys-row").querySelector(".tools")!.prepend(sync);
  else $("bar").append(sync);
  bar.hidden = !on;
  drawn = "";
  if (on && state.vod) drawTheatre(now());
}

export function toggleTheatre(): void {
  wanted = !on;
  store("dvr:theatre", wanted);
  apply();
  if (wide.matches) osd(on ? "THEATRE MODE · T TO LEAVE" : "THEATRE MODE OFF");
}

/** Called from tick() with the playing time. */
export function drawTheatre(t: number): void {
  if (!on || !state.vod) return;
  const v = vod(), d = v.duration || state.player?.getDuration?.() || 0;
  if (!(d > 0)) return;
  const sig = `${v.id}|${v.chapters.length}|${Math.round(d)}`;
  if (sig !== drawn) {
    drawn = sig;
    segs.textContent = "";
    const chs = v.chapters.length ? v.chapters : [[0, ""] as const];
    chs.forEach(([at, label], i) => {
      const to = i + 1 < chs.length ? chs[i + 1]![0] : d;
      if (at >= d) return;
      const seg = document.createElement("div");
      seg.style.left = (at / d) * 100 + "%";
      seg.style.width = (Math.max(0, Math.min(to, d) - at) / d) * 100 + "%";
      seg.style.background = v.chapters.length ? kindColor(kindOf(label)) : VFD.lit;
      segs.append(seg);
    });
  }
  const r = Math.max(0, Math.min(1, t / d)) * 100 + "%";
  shade.style.left = r;
  head.style.left = r;
}

function peek(show: boolean) {
  clearTimeout(peekTimer);
  if (show) $("video").classList.add("peek");
  else peekTimer = window.setTimeout(() => $("video").classList.remove("peek"), 700);
}

export function initTheatre(): void {
  bar = $("lwod"); segs = bar.querySelector(".segs")!; shade = bar.querySelector(".shade")!;
  head = bar.querySelector(".head")!; tip = $("lwod-tip");
  $("theatre").onclick = toggleTheatre;
  wanted = stored("dvr:theatre", false);
  wide.addEventListener("change", apply);
  apply();

  const timeAt = (e: MouseEvent) => {
    const r = bar.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (vod().duration || 0);
  };
  for (const el of [bar, $("deck")]) {
    el.addEventListener("pointerenter", () => peek(true));
    el.addEventListener("pointerleave", () => peek(false));
  }
  bar.addEventListener("click", (e) => { if (state.ready && state.vod) state.player!.seekTo(timeAt(e), true); });
  bar.addEventListener("mousemove", (e) => {
    if (!state.vod) return;
    const s = timeAt(e), i = chapterAt(s), ch = i >= 0 ? vod().chapters[i] : null;
    const line = document.createElement("span");
    if (ch) {
      const dot = document.createElement("i");
      dot.style.background = kindColor(kindOf(ch[1]));
      line.append(dot);
    }
    line.append(`${fmt(s)}${ch ? " · " + ch[1] : ""}`);
    tip.replaceChildren(preview(s), line);
    const w = bar.clientWidth, x = (e.clientX - bar.getBoundingClientRect().left) / pageZoom();
    tip.style.left = Math.min(Math.max(x, 140), w - 140) + "px";
    tip.style.bottom = `calc(100% + ${$("deck").offsetHeight + 8}px)`; // above the keys, which come up with it
    tip.hidden = false;
  });
  bar.addEventListener("mouseleave", () => (tip.hidden = true));
}
