// DGG DVR's player: a YouTube VOD (or a Kick recording) with destiny.gg chat replayed beside it.
// Chat comes from vyneer.me/tools/logs in 30-minute pieces; start times from data/vods.json
// (the player reads its copy without chapters, data/tapes.json; lib/tapes.ts).
import type { Chapter, KickRecord, Vod, VodRecord } from "../lib/types";
import { isKickPlaylist, askLookedUp, expandAt, isKickId, lookedUp, kickId, kickPathStart, parseClip, recordingId, shortLink } from "../lib/links";
import { kickMap } from "../lib/sync";
import { bucketOf, fromRow, type TapeRow } from "../lib/tapes";
import { cleanTitle, linkTime, parseTime } from "../lib/time";
import { $, store, stored, typing, unstore } from "../ui/dom";
import { route } from "../ui/nav";
import { pasteBox } from "../ui/paste";
import type { Player, PlayerEvents } from "./state";
import { now, onAir, playing, state, vod, video } from "./state";
import { copy, drawDisplay, initDeck, osd, press, status } from "./deck";
import { initMedia, mediaTick } from "./media";
import { beginChat, chatTick, clearChat, initChat, loadHistory, noChat, note } from "./chat";
import { drawHeat, initHeat, resetHeat } from "./heat";
import { drawTheatre, initTheatre, toggleTheatre } from "./theatre";
import { chaptersChanged, chapterTick, chaptersOpened, initChapters, onPlayerState, rateChanged, stepRate } from "./chapters";
import { initSaid, saidOpened, saidTick } from "./readalong";
import { initQol, shot } from "./qol";
import { clipTapeChanged, initClip } from "./clip";
import { initSearch, openSaid } from "./search";
import { initChatters } from "./chatters";
import { ClockPlayer } from "./clock";
import { drawBar, initPopped, popOut, popped, sayWhere } from "./popout";
import { stamp } from "../lib/zones";
import { LEAD, filmChapters, filmOpensAt, filmParams, filmSpan, type FilmSpan } from "../lib/films";
import { KickPlayer, pip, destinyRecording, loadHls, initKick, kickEmbeds, kickOpened, kickQuality, kickTick, kickTools, noKickTools, sourceKey, sourcePref } from "./kick";
import { fillPasted, initPasted } from "./pasted";
import { liveTick } from "./live";
import { initMini, miniTick } from "./mini";
import { initMoments, momentsGone, momentsTick } from "./moments";
import { initRoom, roomId, roomRoute, roomTape, roomTick, youActed } from "./room";
import { clockOf, momentAt } from "../lib/cuts";
import { editOf, editTick, initEdits, loadEdits } from "./edits";
import { clipSpan, clipTick, clipUrl, initClipLink, setClipSpan } from "./cliplink";
export { miniTick };

/** The picture the page put over the player before it started (Shell.astro), gone once it's ready. */
const noPoster = () => document.querySelector("#player-wrap > .poster")?.remove();

// ---------- links ----------
/** This tape at t seconds, as a link (with a message to highlight, m=). */
export function shareUrl(t: number, msg?: string | null): string {
  const v = vod(), u = new URL("watch.html", location.href); // from the overview too (the miniplayer)
  if (v.clock) { // chat replay without video: its window and label
    u.searchParams.set("chat", String(v.start));
    u.searchParams.set("len", String(v.duration));
    if (v.title) u.searchParams.set("title", v.title);
    if (v.film) filmParams(u.searchParams, v.film);
    u.searchParams.set("t", linkTime(t));
    if (msg) u.searchParams.set("m", msg);
    if (popped()) for (const k of ["pop", "follow"]) { const x = new URLSearchParams(location.search).get(k); if (x) u.searchParams.set(k, x); }
    return u.toString();
  }
  const listed = !!v.kick && !v.live && v.startFrom !== "hand" && (state.kickRecs.some((r) => r[4] === v.kick) || lookedUp.has(recordingId(v.kick)));
  if (listed) u.searchParams.set("kick", recordingId(v.kick!)); // the list has the rest
  else if (v.kick) { // any other Kick recording travels as its playlist, go-live time and title
    u.searchParams.set("kick", v.kick);
    if (v.title) u.searchParams.set("title", v.title);
    if (v.expGiven && v.exp) u.searchParams.set("exp", String(v.exp)); // when Kick deletes it, if the link said
  } else u.searchParams.set("v", v.id);
  if (v.live) u.searchParams.set("live", "1");
  if (v.live && v.channel) u.searchParams.set("ch", v.channel);
  if (v.noChat) u.searchParams.set("nochat", "1");
  const live = onAir();
  if (!live || live.to - t > 60) u.searchParams.set("t", linkTime(t)); // at a live stream's newest moment: no time, so it opens live
  if (v.custom && !listed && v.start && v.startFrom !== "kick-path" && !v.cuts) u.searchParams.set("start", String(v.start)); // so shared links keep a typed start time
  if (msg) u.searchParams.set("m", msg);
  return u.toString();
}

/** Puts a link to this tape in the address bar, while the player is the view (not the miniplayer). */
export function setAddress(url: string): void {
  if (route() !== "player") return;
  const id = roomId(); // watching together: a reload comes back to the room
  if (id) { const u = new URL(url, location.href); u.searchParams.set("room", id); url = u.toString(); }
  history.replaceState(null, "", url);
}

// The address bar follows playback (each whole second, replacing rather than adding history),
// so a refresh or a copied address resumes here. A message link's m= stays until the
// video moves on from where it opened.
let urlSecond = -1, urlMsg: string | null = null, urlVod: Vod | null = null;
function followUrl(t: number) {
  if (urlVod !== state.vod) { urlVod = state.vod; urlMsg = state.focus; urlSecond = -1; }
  const part = clipSpan();
  if (part) { if (urlSecond !== -2) { urlSecond = -2; setAddress(clipUrl(part)); } return; } // a clip's link stays as it came
  const s = Math.floor(t);
  if (s === urlSecond) return;
  if (urlSecond >= 0) urlMsg = null; // it played on or was moved: the moment is the link now
  urlSecond = s;
  setAddress(shareUrl(s, urlMsg));
}

// Where each tape was left, in this browser only, for the overview's Continue watching.
let lastSave = 0;
function savePosition(t: number) {
  if (!playing() || Date.now() - lastSave < 5000 || vod().clock) return; // chat alone isn't a tape to continue
  lastSave = Date.now();
  const all = stored<Record<string, { t: number; at: number }>>("dvr:positions", {});
  all[vod().id] = { t: Math.floor(t), at: Date.now() };
  store("dvr:positions", all);
}

// ---------- chat sync ----------
// A viewer's own offset, in whole seconds (positive = chat later). Remembered per stream in this
// browser (timing is off by a different amount on each stream), never put in links. Each change
// shows on the dot matrix for a moment.
let delays: Record<string, number> = {};
export function setDelay(d: number, announce = true): void {
  state.delay = d; state.last = null; resetHeat();
  const s = `${d > 0 ? "+" : ""}${d}`;
  $("delay-val").textContent = s + "s";
  $("delay-val").classList.toggle("off", d !== 0);
  $("delay-read").textContent = d ? `CHAT ${s}S` : "";
  if (state.vod && announce) {
    if (d) delays[state.vod.id] = d; else delete delays[state.vod.id];
    store("dvr:delays", delays);
  }
  if (announce) osd(d === 0 ? "CHAT IN SYNC" : `CHAT ${s}S · ${d > 0 ? "LATER" : "EARLIER"}`);
}

// ---------- keys ----------
const toggle = () => state.ready && (playing() ? state.player!.pauseVideo() : state.player!.playVideo());
const skip = (s: number) => state.ready && state.player!.seekTo(Math.max(0, now() + s), true);
// How far ← and → go: 5 s, or what's picked in the list of keys (?), remembered.
const ARROW_STEPS = [5, 10, 20, 30, 60];
let arrowStep = 5;
function setArrowStep(s: number, keep = true) {
  arrowStep = ARROW_STEPS.includes(s) ? s : 5;
  if (keep) store("dvr:arrow-step", arrowStep);
  $<HTMLSelectElement>("arrow-step").value = String(arrowStep);
  $("back").title = `Back 10 s (j), ${arrowStep} s (←, set under ?) · right click: 60 s`;
  $("fwd").title = `Forward 10 s (l), ${arrowStep} s (→, set under ?) · right click: 60 s`;
}
const earlier = () => { press("delay-down"); setDelay(state.delay - 1); };
const later = () => { press("delay-up"); setDelay(state.delay + 1); };
const inSync = () => { press("delay-val"); setDelay(0); };

// The wordmark goes back to the overview at the moment playing here (its clock view).
export function overviewHref(): string {
  if (!state.vod || !state.vod.start) return "./";
  if (state.vod.film) return "./?view=list&channel=dinkdonk";
  return `./?view=clock&at=${Math.floor(state.vod.cuts ? momentAt(state.vod.cuts, now()) : state.vod.start + now())}`;
}

// Chapter skip: back goes to the start of this chapter, or to the one before when within
// 3 s of its start (like a CD player); forward goes to the next chapter's start.
function chapterJump(dir: number) {
  const ch = state.vod && state.vod.chapters;
  if (!state.ready || !ch || !ch.length) return;
  const t = now();
  let i = -1;
  ch.forEach(([c], j) => { if (c <= t + 0.5) i = j; });
  press(dir < 0 ? "ch-prev" : "ch-next");
  if (dir > 0 && i + 1 >= ch.length) { osd("LAST CHAPTER"); return; }
  const to = dir > 0 ? ch[i + 1]![0] : i >= 0 && t - ch[i]![0] > 3 ? ch[i]![0] : ch[Math.max(0, i - 1)]![0];
  state.player!.seekTo(to, true);
}
function stream(dir: number) { // dir 1: the next (newer) stream; the list is newest first
  const i = state.vods.findIndex((v) => v.id === vod().id);
  const v = i < 0 ? null : state.vods[i - dir];
  if (v) { osd(dir > 0 ? "NEXT STREAM" : "PREVIOUS STREAM"); open(v.id, 0, null); } else osd(dir > 0 ? "NEWEST STREAM" : "OLDEST STREAM");
}

// Full screen: the player, the deck and chat together, so the keys below keep working
// (YouTube's own full screen takes only its frame).
function fullScreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else $("pmain").requestFullscreen().catch(() => {});
}

// ---------- the tape ----------
async function tick() {
  if (!state.vod) return;
  const t = now();
  if (route() !== "player") miniTick();
  sayWhere(t);
  drawBar();
  editTick(t);
  roomTick(t);
  // A live stream grows (YouTube's, or Kick's recording as it's written): its length is the
  // player's, asked again as it plays.
  const v = state.vod;
  if (state.ready && v.custom && v.duration && state.player?.getDuration) {
    const d = Math.floor(state.player.getDuration() || 0);
    if (d > v.duration + 5) v.duration = d;
  }
  if ((!state.vod.start && !state.vod.noChat) || !state.vod.duration) { if (state.ready) drawDisplay(t); return; } // a pasted video still waiting for its start time
  if (!v.noChat) { chatTick(t); momentsTick(t); }
  drawHeat(t);
  drawTheatre(t);
  drawDisplay(t);
  if (!state.ready) return; // chat shows the opening moment while the player starts
  clipTick(t);
  chapterTick(t);
  saidTick(t);
  mediaTick(t);
  savePosition(t);
  if (route() === "player") followUrl(t);
  if (state.vod.kick) kickTick(t);
  liveTick(t);
}

function addTapeOption(id: string, text: string) {
  if ($("vod").querySelector(`option[value="${CSS.escape(id)}"]`)) return; // opened before (Back, Forward)
  const o = document.createElement("option");
  o.value = id; o.textContent = text; $("vod").prepend(o);
}

/** Takes the player down (a Kick <video> and its hls.js, or YouTube's frame); a fresh #player takes its place. */
function dropPlayer() {
  const p = state.player;
  state.player = null; state.ready = false;
  noPoster();
  if (!p) return;
  if (p.isKick) (p as KickPlayer).destroy();
  else p.destroy?.();
  if (!document.getElementById("player")) { const d = document.createElement("div"); d.id = "player"; $("player-wrap").prepend(d); }
  noKickTools();
  clipTapeChanged();
}

/** The miniplayer's close: the tape stops and goes. */
export function closePlayer(): void {
  dropPlayer();
  state.vod = null; state.focus = null; state.pieces = new Map(); state.last = null;
  clearChat();
  momentsGone(); setClipSpan(null);
  $("toast").hidden = true; $("endcard").hidden = true;
}
export const hasTape = (): boolean => !!state.vod;
export const currentTime = (): number => now();

let opening = 0; // counts open() calls: only the last one picked goes on
/** Opens a tape: one of the list's streams, any YouTube video, or a Kick recording. */
export async function open(id: string, t: number, msg: string | null, start?: number | null,
  kick?: { src: string; title: string; exp: number | null; live?: boolean; channel?: string | undefined } | null,
  live?: { channel?: string | undefined } | null, clock?: ClockTape | null, plain = false): Promise<void> {
  const known = state.vods.find((v) => v.id === id);
  const gen = ++opening;
  setClipSpan(null); $("toast").hidden = true;
  if (known) { await withChapters(known); if (gen !== opening) return; } // another tape was picked meanwhile
  let v: Vod | undefined = known;
  // One of Destiny's streams that Kick still has plays from Kick's copy, unless SOURCE says YouTube.
  const rec = !kick && v ? destinyRecording(v) : null, viaKick = !!rec && sourcePref() === "kick";
  // YouTube's player loads the next video itself; a Kick recording gets a <video> of its own (kick.ts).
  if (state.player && (kick || clock || viaKick || state.player.isKick || state.player.isClock || !state.ready)) dropPlayer();
  if (clock) {
    v = { id, custom: true, clock: true, title: clock.title, date: "", start: clock.start, duration: clock.len, fixes: [], chapters: [], source: "manual" };
    if (clock.film) { v.film = clock.film; v.chapters = filmChapters(clock.film, clock.len); }
    addTapeOption(id, `Chat replay: ${clock.title || stamp(clock.start)}`);
  } else if (kick) {
    v = { id, custom: true, kick: kick.src, title: kick.title || "Kick VOD", date: "", start: start || kickPathStart(kick.src),
      startFrom: start ? "kick" : "kick-path", duration: 0, fixes: [], chapters: [], source: "manual", exp: kick.exp, expGiven: !!kick.exp, live: !!kick.live, ...(kick.channel ? { channel: kick.channel } : {}) };
    addTapeOption(id, `Kick: ${v.title}`);
  } else if (!v) {
    // Not in the index: any YouTube video. One of Destiny's own that was cut from streams brings their chat;
    // another's start time comes from the link (&start=) or the viewer.
    const edit = plain || start || live ? null : await editOf(id);
    if (gen !== opening) return;
    v = edit?.c.length ? { id, custom: true, title: edit.t, date: "", start: clockOf(edit.c), duration: edit.d, cuts: edit.c, fixes: [], chapters: [], source: "manual" } : { id, custom: true, title: "", date: "", start: start || null, duration: 0, fixes: [], chapters: [], source: "manual",
      ...(live ? { live: true, channel: live.channel || "destiny" } : {}) };
    addTapeOption(id, "Pasted video");
  }
  const tape = v;
  if (tape.custom && !tape.clock) tape.noChat = plain;
  $("chat-pop").hidden = !!tape.cuts; // a window of its own runs straight through the time of day
  momentsGone();
  tape.viaKick = viaKick ? rec : null;
  sourceKey(rec, viaKick);
  state.vod = tape; state.focus = msg; state.pieces = new Map(); state.last = null; state.openAt = t || 0;
  tapeTitle();
  setDelay(delays[id] || 0, false);
  $<HTMLSelectElement>("vod").value = id;
  $("ch-prev").hidden = $("ch-next").hidden = !tape.chapters.length;
  chaptersOpened();
  void saidOpened();
  resetHeat();
  setAddress(shareUrl(t || 0, msg));
  // Chat, and the emotes and flairs of the moment, load while the player starts.
  if (tape.noChat) noChat(); else if (!tape.custom || tape.clock) beginChat(t);
  const events: PlayerEvents = {
    onReady: () => { state.ready = true; noPoster(); if (tape.custom && !tape.clock) fillPasted(t); },
    onStateChange: (e) => onPlayerState(e.data),
    onPlaybackRateChange: (e) => rateChanged(e.data),
    onError: (e) => {
      noPoster();
      clearChat();
      note(tape.viaKick ? `Kick's copy of this stream won't play here (${e.data}). Press SOURCE (KICK) under the video to play the YouTube upload.`
        : tape.kick ? `This Kick video won't play here (${e.data}): Kick may have removed it or changed how its videos load.`
        : `YouTube won't play this video here (error ${e.data}): it may be removed, private, or not allowed in embeds.`);
    },
  };
  $("clip-wrap").hidden = !!tape.clock || (!!tape.live && !tape.kick); // a clip's link works for any tape, a file for Kick's (clip.ts)
  if (tape.clock) {
    state.player = new ClockPlayer("player", { start: tape.start!, at: t || 0, duration: tape.duration, title: tape.title, events,
      ...(tape.film ? { film: () => tape.film!, setFilm: setFilmStart } : {}) });
  } else if (tape.kick) {
    const p = new KickPlayer("player", { src: tape.kick, start: t || 0, title: tape.title, author: "Kick", events, live: !!tape.live });
    state.player = p;
    kickQuality(p);
    kickOpened(tape);
    kickEmbeds(tape);
  } else if (viaKick && rec && known) {
    const p = new KickPlayer("player", { src: rec.src, start: t || 0, title: tape.title, author: "Kick", events, map: kickMap(known, rec.parts),
      parts: rec.parts.map((p) => p.src), poster: `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg` });
    state.player = p;
    kickQuality(p);
    kickTools();
  } else if (state.player && state.ready) {
    state.player.loadVideoById!({ videoId: id, startSeconds: t || 0 });
    if (tape.custom) fillPasted(t);
  } else {
    await youTubeApi();
    if (state.vod !== tape) return; // another tape was picked meanwhile
    // youtube-nocookie.com: YouTube's privacy-enhanced mode, which YouTube says keeps nothing about the viewer until the video plays.
    state.player = new window.YT!.Player("player", { host: YT_HOST, videoId: id, playerVars: { start: Math.floor(t || 0), rel: 0, playsinline: 1 }, events });
  }
  if (tape.custom) { status(); return; }
}

function wire() {
  $("back").onclick = () => skip(-10); $("fwd").onclick = () => skip(10); $("play").onclick = toggle;
  $("delay-down").onclick = earlier; $("delay-up").onclick = later; $("delay-val").onclick = inSync;
  $("copy").onclick = () => state.ready && copy(shortLink(shareUrl(now())), "Link copied");
  $("vod").onchange = () => open($<HTMLSelectElement>("vod").value, 0, null);
  const brand = $<HTMLAnchorElement>("brand");
  for (const ev of ["pointerdown", "focus", "click", "contextmenu"]) brand.addEventListener(ev, () => { brand.href = overviewHref(); });
  $("ch-prev").onclick = () => chapterJump(-1); $("ch-next").onclick = () => chapterJump(1);
  // The lock screen and media keys: the same keys.
  initMedia({
    toggle: (play) => { if (state.ready) { if (play) state.player!.playVideo(); else state.player!.pauseVideo(); } },
    skip, chapter: chapterJump, seek: (s) => { if (state.ready) state.player!.seekTo(Math.max(0, s), true); },
  });

  // Right click: the same key, further. Back/forward 60 s, chat sync 5 s, the link without a time,
  // and the chapter keys go to the previous or next stream.
  const alt = (id: string, fn: () => void) => $(id).addEventListener("contextmenu", (e) => { e.preventDefault(); if (!state.ready) return; press(id); fn(); });
  alt("back", () => skip(-60)); alt("fwd", () => skip(60));
  alt("delay-down", () => setDelay(state.delay - 5)); alt("delay-up", () => setDelay(state.delay + 5));
  alt("copy", () => { const u = new URL(shareUrl(0)); u.searchParams.delete("t"); void copy(shortLink(u.toString()), "Link to the stream copied"); });
  alt("ch-prev", () => stream(-1)); alt("ch-next", () => stream(1));

  const step = $<HTMLSelectElement>("arrow-step");
  step.append(...ARROW_STEPS.map((s) => new Option(s < 60 ? `${s} s` : "1 min", String(s))));
  step.onchange = () => setArrowStep(Number(step.value));
  setArrowStep(stored("dvr:arrow-step", 5), false);

  $("full").onclick = fullScreen;
  $("chat-pop").onclick = popOut;
  // Keys stay with the page. A click in the video moves focus into YouTube's frame, where neither
  // these keys nor YouTube's speed keys reach (the embed has none), so focus comes straight back.
  window.addEventListener("blur", () => setTimeout(() => {
    const a = document.activeElement;
    if (a && a.tagName === "IFRAME" && a.closest("#player-wrap")) { youActed(); (a as HTMLElement).blur(); }
  }, 0));
  // A Kick recording's <video> too: with the focus in its own controls Chrome's arrows jump 1% of the
  // recording (over a minute) and its seek bar keeps the keys from the page. Reached with Tab, it keeps it.
  let tabbed = false;
  document.addEventListener("keydown", (e) => { tabbed = e.key === "Tab"; }, true);
  document.addEventListener("pointerdown", () => { tabbed = false; }, true);
  document.addEventListener("focusin", (e) => {
    const v = (e.target as Element).closest<HTMLElement>("#player-wrap video");
    if (v && !tabbed) setTimeout(() => v.blur(), 0);
  });
  // Heard on the way down, so those controls don't act on a key as well as the page.
  document.addEventListener("keydown", (e) => {
    if (!state.ready || route() !== "player" || typing(e)) return;
    if ((e.target as Element).closest("button") && (e.key === " " || e.key === "Enter")) return;
    const keys: Record<string, () => unknown> = {
      " ": () => { press("play"); toggle(); }, k: () => { press("play"); toggle(); },
      j: () => { press("back"); skip(-10); }, l: () => { press("fwd"); skip(10); },
      ArrowLeft: () => (e.shiftKey ? chapterJump(-1) : skip(-arrowStep)), ArrowRight: () => (e.shiftKey ? chapterJump(1) : skip(arrowStep)),
      ">": () => { press("speed-up"); stepRate(1); }, "<": () => { press("speed-down"); stepRate(-1); },
      "[": earlier, "]": later, "\\": inSync,
      c: () => $("copy").click(),
      s: () => { if (!$("shot").hidden) { press("shot"); void shot(false); } },
      p: () => { if (!$("pip").hidden) { press("pip"); void pip(); } },
      f: () => { press("full"); fullScreen(); },
      t: () => { press("theatre"); toggleTheatre(); },
      m: () => { const p: Player = state.player!; if (p.isMuted()) { p.unMute(); osd("SOUND ON"); } else { p.mute(); osd("MUTED"); } },
    };
    const fn = keys[e.key];
    if (!fn) return;
    e.preventDefault();
    if ((e.target as Element).closest("#player-wrap video")) e.stopPropagation();
    fn();
  }, true);
  pasteBox($<HTMLFormElement>("paste-form"), $<HTMLInputElement>("paste"));
}

// ---------- starting ----------
// Everything the first moment needs starts at once, side by side: the lists, the emote history,
// YouTube's player script, and hls.js for Kick recordings (cached after the first visit).
let youTube: Promise<void> | null = null;
/** Where the player's frame comes from: YouTube's privacy-enhanced mode. */
const YT_HOST = "https://www.youtube-nocookie.com";
/** YouTube's IFrame API, loaded once. Its script comes straight from the address found at build
 *  time (astro.config.mjs): www.youtube.com/iframe_api, which only names it, sets YouTube's cookies,
 *  so that is used only when the build didn't find it or the address no longer loads. */
function youTubeApi(): Promise<void> {
  youTube ??= new Promise<void>((ok) => {
    if (window.YT && window.YT.loaded) { ok(); return; }
    const before = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { before?.(); ok(); };
    const load = (src: string, fallback?: string) => {
      const s = document.createElement("script");
      s.src = src;
      if (fallback) s.onerror = () => { s.remove(); load(fallback); };
      document.head.append(s);
    };
    const api = "https://www.youtube.com/iframe_api";
    if (import.meta.env.YT_WIDGET) load(import.meta.env.YT_WIDGET, api); else load(api);
  });
  return youTube;
}

const get = <T>(path: string) => fetch(path).then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(`${path}: ${r.status}`))));

/** The lists (data/tapes.json, the streams without their chapters, and data/kick-vods.json), once,
 * with the tape list filled. */
let lists: Promise<void> | null = null;
function loadLists(): Promise<void> {
  lists ??= Promise.all([
    get<TapeRow[]>("data/tapes.json"),
    fetch("data/kick-vods.json").then((r) => (r.ok ? (r.json() as Promise<KickRecord[]>) : [])).catch(() => [] as KickRecord[]),
  ]).then(([rows, recs]) => {
    const vods = rows.map(fromRow);
    state.vods = vods;
    state.kickRecs = recs;
    const frag = document.createDocumentFragment();
    for (const v of vods) {
      const o = document.createElement("option");
      o.value = v.id; o.textContent = v.title;
      frag.append(o);
    }
    $("vod").append(frag);
  });
  return lists;
}

/** A stream's chapters (data/chapters/<bucket>.json, with its neighbours'), fetched once per bucket. */
const buckets = new Map<number, Promise<Record<string, Chapter[]>>>();
function chapterBucket(id: string) {
  const n = bucketOf(id);
  let b = buckets.get(n);
  if (!b) { b = get<Record<string, Chapter[]>>(`data/chapters/${n}.json`).catch(() => { buckets.delete(n); return {}; }); buckets.set(n, b); }
  return b;
}
async function withChapters(v: VodRecord): Promise<void> {
  const got = (await chapterBucket(v.id))[v.id];
  if (got) v.chapters = got;
}

/** Chat replay without video (watch.html?chat=<unix start>&len=<seconds>&title=…&t=…). */
export interface ClockTape { start: number; len: number; title: string; film: FilmSpan | null }
const DAY = 86400;
function clockFrom(q: URLSearchParams): ClockTape | null {
  if (!/^\d{9,11}$/.test(q.get("chat") || "")) return null;
  const len = Math.round(Number(q.get("len")));
  const start = +q.get("chat")!, secs = Number.isFinite(len) && len >= 60 ? Math.min(len, 2 * DAY) : 8 * 3600;
  return { start, len: secs, title: (q.get("title") || "").slice(0, 120), film: filmSpan(q, secs, filmStarts()[start] ?? null) };
}
// Where films start, for the ones a viewer set (FILM STARTS HERE on the clock), by the replay's
// start: DinkDonk's times are when somebody logged them. In this browser, and in links copied from it.
const filmStarts = () => stored<Record<string, number>>("dvr:film-starts", {});
/** The film starts at `at` (seconds into the replay); null: DinkDonk's time again. */
function setFilmStart(at: number | null): void {
  const v = vod(), all = filmStarts();
  if (!v.film) return;
  if (at === null) delete all[v.start!]; else all[v.start!] = Math.floor(at);
  store("dvr:film-starts", all);
  v.film = { at: at === null ? Math.min(LEAD, v.duration) : Math.floor(at), run: v.film.run, own: at !== null };
  v.chapters = filmChapters(v.film, v.duration);
  chaptersChanged();
  setAddress(shareUrl(now()));
  tapeTitle();
  status();
  osd(at === null ? "DINKDONK'S START" : "FILM STARTS HERE");
}
const clockId = (c: ClockTape) => `chat-${c.start}-${c.len}`;

/** The player's view at an address (watch.html?v=…, ?kick=…, ?chat=…): the first one, and each one after. */
/** The browser tab (and history, bookmarks): the stream and its date. */
function tapeTitle() {
  const v = state.vod;
  if (!v) return;
  const name = v.clock ? `Chat replay${v.title ? ": " + v.title : ""} (${stamp(v.start! + (v.film ? v.film.at : 0))})` : cleanTitle(v.title || "") || (v.kick ? "Kick recording" : "Video");
  document.title = `${name}${v.date ? ` (${v.date})` : ""} · DGG DVR`;
}

export async function playerRoute(u: URL): Promise<void> {
  const q = expandAt(u.searchParams);
  if (q.has("room") && !q.has("v") && !q.has("kick") && !q.has("chat")) { // an invite, strawwaffle.dev/r/<room>: what it's showing
    const tape = await roomTape(q.get("room")!);
    for (const [k, v] of new URLSearchParams(tape ?? "")) q.set(k, v);
  }
  roomRoute(q.get("room"));
  const msg = q.get("m"), part = parseClip(q.get("clip"));
  let t = part ? part.a : parseTime(q.get("t"));
  if (isKickId(q.get("kick"))) { // a recording by its id alone: the rest is in the list
    await loadLists();
    const id = q.get("kick")!, hit = state.kickRecs.find((x) => recordingId(x[4]) === id), k = hit ? null : await askLookedUp(id);
    const r = hit ?? (k && ([k.channel, k.start, 0, k.exp, k.src, k.title] as const));
    if (!r) {
      closePlayer();
      note("This Kick recording is gone: Kick deletes them after about 30 days. Pick another stream above.");
      return;
    }
    q.set("kick", r[4]);
    for (const [k, v] of [["start", r[1]], ["title", `${r[0]}: ${r[5]}`], ["exp", r[3]]] as const) if (v && !q.has(k)) q.set(k, String(v));
  }
  const kickSrc = isKickPlaylist(q.get("kick")) ? q.get("kick")! : null;
  const exp = /^\d{9,11}$/.test(q.get("exp") || "") ? +q.get("exp")! : null; // when Kick deletes the recording
  // A live stream (the overview's LIVE block and badge): &live=1, and whose it is (&ch=, a Kick channel).
  const live = q.get("live") === "1", channel = /^[\w-]{1,40}$/.test(q.get("ch") || "") ? q.get("ch")!.toLowerCase() : undefined;
  const kick = kickSrc ? { src: kickSrc, title: (q.get("title") || "").slice(0, 200), exp, live, channel } : null;
  const start = /^\d{9,11}$/.test(q.get("start") || "") ? +q.get("start")! : null;
  const clock = clockFrom(q), plain = q.get("nochat") === "1"; // just the video
  const asked = clock ? clockId(clock) : kick ? kickId(kick.src) : q.get("v");
  const said = (q.get("said") || "").slice(0, 200); // from the overview's SAID results: that search, open
  // The tape already here (back from the miniplayer, or a link to it): it plays on, moved only
  // when the link asks for a moment well away from where it is.
  if (state.vod && !msg && (asked === state.vod.id || !asked)) {
    if (t !== null && state.ready && Math.abs(t - now()) > 10) state.player!.seekTo(t, true);
    setAddress(shareUrl(now(), null));
    tapeTitle();
    if (said) openSaid(said);
    if (part) setClipSpan(part);
    return;
  }
  if (clock) { // chat alone: no player to load, nor the lists
    void loadHistory().catch(() => {});
    if (t === null && msg) t = Math.max(0, +msg.split("-")[0]! - clock.start); // a message link: where it was said
    await open(clockId(clock), t ?? (clock.film ? filmOpensAt(clock.film) : 0), msg, null, null, null, clock);
    if (popped()) { // chat in its own window (popout.ts): the opener's offset to start with, and following it
      const d = Math.round(Number(q.get("d")));
      if (d && Math.abs(d) < 3600) setDelay(d, false);
      if (!document.getElementById("pop-bar")) initPopped(/^\w{1,16}$/.test(q.get("follow") || "") ? q.get("follow") : null);
    }
    if (said) openSaid(said);
    return;
  }
  if (part) setClipSpan(part); // the bar at once; open() clears it, and it is set again once the tape is
  // A Kick link needs only hls.js; one of Destiny's streams may play from Kick's copy or YouTube.
  void loadHls().catch(() => {});
  if (!kick) void youTubeApi();
  void loadHistory().catch(() => {});
  const listed = loadLists();
  if (!kick && asked) void chapterBucket(asked); // alongside the list
  if (!kick) void loadEdits();
  // A message link without a time opens where that message was, with the tape's own sync.
  const atMessage = (id: string, known: VodRecord | undefined) => {
    if (t !== null || !msg) return;
    const timed: Vod | null = known ?? (start ? { id, title: "", date: "", start, duration: 0, source: "manual", fixes: [], chapters: [] } : null);
    if (!timed) return;
    state.vod = timed;
    setDelay(delays[id] || 0, false);
    t = Math.ceil(video(+msg.split("-")[0]!));
  };
  if (kick) {
    // A Kick recording needs nothing from the lists: it plays while they load.
    atMessage(kickId(kick.src), undefined);
    await open(kickId(kick.src), t || 0, msg, start, kick, null, null, plain);
    await listed;
  } else {
    await listed;
    const id = asked || state.vods[0]!.id;
    atMessage(id, state.vods.find((v) => v.id === id));
    await open(id, t || 0, msg, start, null, live ? { channel } : null, null, plain);
  }
  if (part) setClipSpan(part);
  if (said) openSaid(said);
}

/** Wires the player once; app.ts then calls playerRoute for each address. */
export function initPlayer(): void {
  delays = stored("dvr:delays", {});
  initKick();
  initDeck();
  initChat();
  initHeat();
  initMoments();
  wire();
  initPasted();
  initChapters();
  initSaid();
  initQol();
  initClip();
  initClipLink();
  initEdits();
  initRoom();
  initSearch();
  initChatters();
  initMini();
  initTheatre();
  // Phones: the deck folds to its display under the video (▾ opens the keys), and ⋯ opens the bar's
  // paste box and chat sync (style.css). The deck stays as it was left.
  const deck = $("deck"), deckMore = $("deck-more"), bar = $("bar"), barMore = $("bar-more");
  const setDeck = (open: boolean) => {
    deck.classList.toggle("open", open);
    deckMore.setAttribute("aria-expanded", String(open));
    deckMore.title = open ? "Fewer controls" : "All the controls"; deckMore.setAttribute("aria-label", deckMore.title);
  };
  setDeck(stored("dvr:deck-open", false));
  deckMore.addEventListener("click", () => { const open = !deck.classList.contains("open"); setDeck(open); store("dvr:deck-open", open); });
  // A menu in the folded keys row opened by its key (x, s…): show the controls so it can be seen.
  new MutationObserver(() => { if (!deck.classList.contains("open") && $("keys-row").querySelector("#skip-menu:not([hidden]),#quality-menu:not([hidden]),#clip-panel:not([hidden]),#sleep-menu:not([hidden]),#speed-menu:not([hidden])")) setDeck(true); })
    .observe($("keys-row"), { subtree: true, attributeFilter: ["hidden"] });
  barMore.addEventListener("click",() => barMore.setAttribute("aria-expanded", String(bar.classList.toggle("open"))));
  unstore("dvr:delay"); // one offset for every stream, before Dec 2026
  setInterval(tick, 250);
}
