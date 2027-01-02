// Chat in a window of its own: the POP OUT key beside the chat tabs opens this page as chat alone
// (a clock tape, clock.ts) in a small window: its time, play/pause and chat sync in a thin bar, then
// chat. Opened from a tape it follows that tab: each tab with a tape says where it is on a
// BroadcastChannel a few times a second, as the stream's moment (without the tab's own chat
// offset), and the window keeps its clock there. Its chat offset is its own (it starts at the
// tab's). Play, pause or a skip in the window lets go of the tab (FOLLOW takes it back); if the tab
// goes quiet (closed, another tape) the window carries on on its own clock.
import { clockUrl } from "../lib/links";
import { wallAt } from "../lib/sync";
import { cleanTitle, pad2 } from "../lib/time";
import { prefZone, zoneParts } from "../lib/zones";
import { $ } from "../ui/dom";
import { icon } from "../ui/display";
import { now, playing, state, vod } from "./state";
import { osd } from "./deck";

const CHANNEL = "dgg-dvr-follow";
/** This tab's name on the channel. */
const me = Math.random().toString(36).slice(2, 10);
let channel: BroadcastChannel | null = null;
const chan = () => (channel ??= typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null);

interface Where { from: string; w: number; playing: boolean; rate: number; sent: number }

/** This page is a popped-out chat (watch.html?…&pop=1). */
export const popped = () => document.documentElement.classList.contains("pop");

// ---------- the tab with the tape ----------
let lastSent = 0;
/** Called from the player's tick: where this tab is, for windows following it. */
export function sayWhere(t: number): void {
  if (popped() || !state.vod || !state.vod.start || state.vod.cuts || !state.ready || Date.now() - lastSent < 250) return;
  lastSent = Date.now();
  const msg: Where = { from: me, w: wallAt(state.vod, 0, t), playing: playing(), rate: state.player!.getPlaybackRate(), sent: Date.now() };
  chan()?.postMessage(msg);
}

/** POP OUT: chat alone in a small window, following this tab. */
export function popOut(): void {
  const v = state.vod;
  if (!v || !v.start) { osd("NO START TIME YET"); return; }
  const w = wallAt(v, 0, now());
  // The window's span: the tape's (a clock tape's own), ten minutes more either side; a live one to six hours on from now.
  const start = v.clock ? v.start : v.start - 600;
  let len = v.clock ? v.duration : Math.max(v.duration, 3600) + 1200;
  if (v.live) len = Math.max(len, Date.now() / 1000 - start + 6 * 3600);
  const title = v.clock ? v.title : cleanTitle(v.title || "");
  const url = `${clockUrl(start, len, w, title)}&pop=1&follow=${me}${state.delay ? `&d=${state.delay}` : ""}`;
  const win = window.open(url, `dvr-chat-${me}`, "popup,width=420,height=760");
  if (!win) osd("POP-UPS BLOCKED FOR THIS SITE");
}

// ---------- the window ----------
let following: string | null = null, heard = 0, applying = false, shownPlaying: boolean | null = null;

/** Sets the window up (playerRoute, with pop=1): the bar, following the tab that opened it. */
export function initPopped(follow: string | null): void {
  following = follow;
  const bar = document.createElement("div");
  bar.id = "pop-bar";
  bar.innerHTML = `<span id="pop-time"></span><button type="button" id="pop-play" title="Play or pause (space)"></button><button type="button" id="pop-follow"></button>`;
  $("bar").prepend(bar);
  $("pop-play").onclick = () => { letGo(); if (!state.ready) return; if (playing()) state.player!.pauseVideo(); else state.player!.playVideo(); };
  $("pop-follow").onclick = () => { if (following) letGo(); else { following = follow; heard = 0; } drawBar(); };
  // The window's own transport keys let go of the tab first.
  document.addEventListener("keydown", (e) => {
    if ((e.target as Element).closest("input, select, textarea")) return;
    if ([" ", "k", "j", "l", "ArrowLeft", "ArrowRight"].includes(e.key)) letGo();
  }, true);
  if (!follow) { drawBar(); return; }
  chan()?.addEventListener("message", (e: MessageEvent<Where>) => {
    const m = e.data;
    if (!following || m.from !== following || !state.ready || !state.vod?.clock) return;
    heard = Date.now();
    const p = state.player!;
    const target = m.w + (m.playing ? ((Date.now() - m.sent) / 1000) * m.rate : 0) - state.vod.start!;
    applying = true;
    if (p.getPlaybackRate() !== m.rate) p.setPlaybackRate(m.rate);
    if (Math.abs(p.getCurrentTime() - target) > 1) p.seekTo(target, true);
    if (m.playing && !playing()) p.playVideo();
    if (!m.playing && playing()) p.pauseVideo();
    applying = false;
  });
  setInterval(drawBar, 500);
  drawBar();
}
function letGo() { if (!applying && following) { following = null; drawBar(); } }

/** The bar: the moment, play/pause, and whether it follows the tab. */
export function drawBar(): void {
  if (!popped() || !state.vod?.start) return;
  const p = zoneParts(state.vod.start + now(), prefZone());
  $("pop-time").textContent = `${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}`;
  const on = playing();
  if (on !== shownPlaying) { shownPlaying = on; $("pop-play").innerHTML = icon(on ? "pause" : "play"); $("pop-play").setAttribute("aria-label", on ? "Pause" : "Play"); }
  const f = $("pop-follow"), quiet = !!following && Date.now() - heard > 3000;
  f.hidden = !new URLSearchParams(location.search).get("follow");
  f.textContent = !following ? "FOLLOW" : quiet ? "ON ITS OWN" : "FOLLOWING";
  f.setAttribute("aria-pressed", String(!!following));
  f.title = !following ? "Keep to the player tab that opened it again" : quiet ? "The player tab has gone quiet (closed, or another tape): chat keeps its own time" : "Chat keeps to the player tab that opened it. Click, or play, pause or skip here, to keep time on its own";
}
