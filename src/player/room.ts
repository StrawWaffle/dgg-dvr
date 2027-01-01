// Watching together: a room by link, where play, pause and seeks are shared and people talk in a
// chat drawn like destiny.gg's. The server (auth/src/rooms.ts) keeps the room in memory only: where
// the tape is, who's there, the last messages. Its clock is the one everybody keeps to.
//
// Who has control moves the video for everyone; anybody else who touches it goes on by themselves
// until REJOIN. The ROOM tab has the chat, with the replayed chat above it if wanted.
import { about, keepUp, madeUpIn, placeAt, speedFor, tapeKey, tapeQuery, touched, type Look, type Person, type Play, type Said } from "../lib/rooms";
import { $, store, stored, storedText, typing } from "../ui/dom";
import { go, route } from "../ui/nav";
import { onAir, state } from "./state";
import { setChat } from "./pasted";
import { emoteNames, feed } from "./chat";
import { says } from "../lib/chatwords";
import { calledYou, emotesAre, focusBox, initInput, openMenu, peopleHere, talked } from "./roominput";
import { rateFor, showSide, sideShown } from "./chapters";
import { copy, osd } from "./deck";
import { setClipSpan } from "./cliplink";
import { setAddress, shareUrl } from "./main";

const SERVER = "/dgg-dvr/auth/";
type Guests = "talk" | "watch" | "no";
interface Room { guests: Guests; id: string; you: string; tape: string; play: Play; people: Person[] }
let room: Room | null = null;
let ws: WebSocket | null = null, tries = 0, retry: ReturnType<typeof setTimeout> | undefined;
/** What joining needs again after a dropped connection: kept for this tab (a reload comes back too). */
interface Ticket { id: string; key?: string; name: string; back?: string }
let ticket: Ticket | null = null;
let clock = 0, bestPing = Infinity; // the server's clock minus ours
let onlySigned = false;             // the room invited to takes no guests
let invited: string | null = null;  // a room's link was opened, not joined yet
let account: string | null | undefined; // the destiny.gg account signed in, null for none, undefined: not asked yet
let unread = 0, split = false;

const me = () => room?.people.find((p) => p.id === room!.you);
const control = () => !!me()?.control;
/** In a room without control of the video: nothing here may move it (chapter skipping). */
export const roomLeads = (): boolean => !!room && !control() && !apart;
/** Whoever answers for this tape (when it went live, chat or not): in a room, those with the remote. */
export const roomAsks = (): boolean => !room || control();
/** The room for the address bar, so a reload comes back to it. */
export const roomId = (): string | null => room?.id ?? invited;
/** The replayed chat shows above the room's. */
export const roomSplit = (): boolean => !!room && split && !state.vod?.noChat;

// ---------- the connection ----------
const send = (m: object) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
const here = () => tapeQuery(shareUrl(0));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
async function idOf(key: string) { // as the server's roomId
  return b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`room:${key}`)))).slice(0, 12);
}

function connect() {
  const t = ticket;
  if (!t) return;
  clearTimeout(retry);
  const u = new URL(SERVER + "room", location.href);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  const s = (ws = new WebSocket(u));
  s.onopen = () => {
    bestPing = Infinity;
    const p = room ? { at: placeAt(room.play, Date.now() + clock), playing: room.play.playing, rate: room.play.rate }
      : { at: state.ready ? state.player!.getCurrentTime() || 0 : state.openAt, playing: state.ready && state.player!.getPlayerState() === 1, rate: state.ready ? state.player!.getPlaybackRate() : 1 };
    send({ t: "hello", room: t.id, key: t.key, name: t.name, back: t.back, guests: stored<string>("dvr:room-guests", "talk"), tape: room?.tape ?? (state.vod ? here() : undefined), play: p });
    for (const ms of [0, 300, 900]) setTimeout(() => send({ t: "ping", c: Date.now() }), ms);
  };
  s.onmessage = (e) => { if (ws === s) heard(JSON.parse(String(e.data)) as Msg); };
  s.onclose = () => {
    if (ws !== s) return;
    ws = null;
    if (!ticket) return;
    tries++;
    lines.note("Connection lost. Coming back…", true);
    draw();
    retry = setTimeout(connect, Math.min(15000, 500 * 2 ** tries));
  };
}

type Msg = { t: "welcome"; room: string; you: string; back: string; tape: string; play: Play; from?: number; said: Said[]; guests: Guests; people: Person[]; now: number }
  | { t: "people"; people: Person[]; guests?: Guests } | { t: "play"; play: Play; from?: number; by: string } | { t: "tape"; tape: string; play: Play; by: string }
  | { t: "said"; said: Said } | { t: "note"; text: string } | { t: "no"; why: string } | { t: "pong"; c: number; now: number };
const WHY: Record<string, string> = {
  gone: "That room isn't open. It opens again when its host comes back.", hostless: "This room closed: it had no host for an hour.", removed: "The host removed you from this room.", out: "You can't join rooms here: this account or connection is banned from them.",
  members: "This room is only for people signed in with destiny.gg.", full: "That room is full.",
  signin: "Sign in with destiny.gg to make a room.", banned: "This account can't make or host rooms. You can still join one.",
  name: "Type a name: letters, numbers, spaces and _, 24 at most.", tape: "This can't be watched together.",
};
function heard(m: Msg) {
  if (m.t === "pong") {
    const ping = Date.now() - m.c;
    if (ping < bestPing) { bestPing = ping; clock = m.now + ping / 2 - Date.now(); }
    return;
  }
  if (m.t === "no") {
    const was = ticket?.id;
    leave(false);
    $("room-error").textContent = WHY[m.why] ?? "That didn't work.";
    if (m.why === "members" && was) { invited = was; onlySigned = true; draw(); }
    return;
  }
  if (m.t === "welcome") {
    const again = room?.id === m.room;
    room = { guests: m.guests, id: m.room, you: m.you, tape: m.tape, play: m.play, people: m.people };
    clock = m.now - Date.now(); tries = 0; invited = null;
    ticket = { ...ticket!, id: m.room, back: m.back };
    try { sessionStorage.setItem("dvr:room", JSON.stringify(ticket)); } catch { /* storage off: a reload asks again */ }
    lines.clear();
    peopleHere(m.people.map((p) => p.name));
    for (const s of m.said) heardSaid(s);
    void lines.look().then(() => emotesAre(emoteNames()));
    if (!again) { joined = false; apart = false; catching = 0; lead = control() && m.people.length === 1; began = control() ? null : m.from ?? null; offerUntil = Date.now() + OFFER_MS; setClipSpan(null); say(control() ? "The room is open. INVITE copies its link." : "You're in. The video follows the room."); }
    look = null;
    showSide("room");
    arriving = true; // the page's own tape may still be loading (a reload): roomTick goes to the room's
    if (state.vod) setAddress(shareUrl(state.ready ? state.player!.getCurrentTime() || 0 : state.openAt));
    draw();
    return;
  }
  if (!room) return;
  if (m.t === "people") { room.people = m.people; peopleHere(m.people.map((p) => p.name)); if (m.guests) room.guests = m.guests; draw(); }
  else if (m.t === "play") { if (m.by !== room.you) othersAt = Date.now(); lead = m.by === room.you; room.play = m.play; if (began !== null) began = m.from ?? began; if (m.by !== room.you && !apart) osd(m.play.playing ? "ROOM: PLAY" : "ROOM: PAUSE"); }
  else if (m.t === "tape") {
    const q = new URLSearchParams(m.tape), start = q.get("start");
    room.tape = m.tape; room.play = m.play; lead = m.by === room.you;
    if (tapeKey(m.tape) === (state.vod ? tapeKey(here()) : "")) setChat(start ? +start : null, q.get("nochat") === "1"); // one of ours coming back too: the last one counts for all
    else if (m.by !== room.you) { apart = false; catching = 0; began = null; toTape(); }
    draw();
  }
  else if (m.t === "said") {
    heardSaid(m.said);
    if (sideShown() !== "room" && m.said.from !== room.you) { unread++; drawTab(); }
  } else if (m.t === "note") say(m.text);
}

function heardSaid(s: Said) {
  lines.add(s);
  if (room!.people.some((p) => p.name === s.name)) talked(s.name, s.ts);
  const you = me();
  if (you && s.from !== you.id && says(s.text, you.name)) calledYou(s.name);
}

// ---------- the video ----------
let joined = false;        // the player has played here: browsers want a click first
let apart = false;         // gone on by yourself, until REJOIN
let catching = 0;          // making up what was missed, at this speed (apart meanwhile)
let began: number | null = null, offerUntil = 0; // where the room began this tape: offered to who comes later
let rateSet = 0, rateAt = 0; // the speed we gave the player for the room's sake, and when
const OFFER_MS = 10 * 60_000, SPEEDS = [1.25, 1.5, 1.75, 2];
let moving = "", movingAt = 0; // the tape the room went to, while it opens here
let arriving = false;      // just in: the room's tape counts, whatever is here
let lead = false;          // the room goes by this player: the one that last played, paused or moved it
let late = 0, jumped = false; // how many seconds too late a jump lands here (loading, YouTube starting at the nearest piece), learnt from each one
let stuckAt = 0, stuckFor = 8000; // since when it should be playing and isn't, and how long until the next nudge
let othersAt = 0;          // when somebody else last played, paused or moved it
let look: Look | null = null, quiet = 0, asked = 0, waiting = false;

/** What a room is showing, for its invite link (/r/<room>); null when it isn't open. */
export async function roomTape(id: string): Promise<string | null> {
  if (!/^[\w-]{12}$/.test(id)) return null;
  if (room?.id === id) return room.tape;
  return fetch(`${SERVER}room/${id}`, { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ tape: string; guests: Guests }>) : null)).then((r) => { onlySigned = r?.guests === "no"; return r?.tape ?? null; }).catch(() => null);
}

/** Opens the room's tape, unless it's the one here. */
function toTape() {
  if (!room || tapeKey(room.tape) === (state.vod ? tapeKey(here()) : "")) return;
  moving = tapeKey(room.tape); movingAt = Date.now(); look = null;
  const t = Math.max(0, Math.floor(placeAt(room.play, Date.now() + clock)));
  go(`watch.html?${room.tape}&t=${t}&room=${room.id}`);
}

/** From the player's tick: keeps to the room, or tells it what was done here. */
export function roomTick(t: number): void {
  liveCatch(t);
  if (!room || !state.vod) { drawBar(); return; }
  const w = Date.now();
  const mine = tapeKey(here());
  if (moving) { if (mine === moving) { moving = ""; quiet = w + 2500; } else if (w - movingAt < 15000) return; else moving = ""; }
  if (arriving) { arriving = false; if (mine !== tapeKey(room.tape)) { toTape(); return; } }
  if (mine !== tapeKey(room.tape)) { // another tape was picked here
    if (control()) { send({ t: "tape", tape: here(), at: t }); room.tape = here(); room.play = { at: t, playing: false, rate: 1, ts: w + clock }; apart = false; joined = false; look = null; }
    else if (!apart) { apart = true; }
    drawBar();
    return;
  }
  // Its start time turned up here, or chat was turned off or on: the same for the others.
  const ours = new URLSearchParams(here()), theirs = new URLSearchParams(room.tape);
  if (control() && (ours.get("nochat") !== theirs.get("nochat") || (ours.get("start") && ours.get("start") !== theirs.get("start")))) { room.tape = here(); send({ t: "tape", tape: room.tape, at: t }); }
  if (!state.ready) { drawBar(); return; }
  const p = state.player!, st = p.getPlayerState();
  const was = look, on = st === 1 ? true : st === 2 || st === 5 || st === 0 ? false : was?.on ?? false; // buffering: as it was
  const speed = p.getPlaybackRate(), forRoom = rateSet > 0 && (speed === rateSet || w - rateAt < 1500);
  if (rateSet === room.play.rate && speed === rateSet && w - rateAt > 1500) rateSet = 0;
  look = { t, w, on, rate: forRoom ? room.play.rate : speed };
  // Starting or stopping as the room does is the room's doing, however long the player took over it.
  const obeyed = !!was && was.on !== on && on === room.play.playing;
  // With the remote: playing while the room doesn't (or the other way) is this person's doing, unless somebody else just changed it.
  const mineNow = control() && joined && !!was && st !== 3 && on !== room.play.playing && w - othersAt > 4000;
  const did = !!was && w > quiet && st !== -1 && !obeyed && (mineNow || touched(was, look));
  if (on && !joined) inSince = w;
  if (did && on && !joined) { joined = true; if (room.play.playing) quiet = 0; else if (control()) tellPlay(look); }
  else if (did && !apart) {
    // A phone that went to sleep pauses its own video, not everybody's.
    if (control() && !(document.hidden && !on)) tellPlay(look);
    else if (!control() && theirDoing(w)) apart = true;
  }
  if (on) joined = true;
  waiting = false;
  if (apart && !catching && rateSet && rateSet !== room.play.rate) setRate(room.play.rate);
  // Not past the end. A live stream's moves in steps, so its newest moment can be some seconds further.
  const live = onAir(), want = Math.min(placeAt(room.play, w + clock), live ? live.to + 10 : Math.max(0, (p.getDuration() || Infinity) - 1));
  behind = want - t;
  // A live stream keeps only its last hours, and has no place at all before it's known to be live.
  const lost = !!live && want < live.from - 5;
  if (lost && control()) { tellPlay(look); drawBar(); return; }
  // Meant to play, but loading or not started for long: a nudge, where the room is.
  if (!on || st === 1 || !room.play.playing) { stuckAt = 0; if (st === 1) stuckFor = 8000; }
  else if (!stuckAt) stuckAt = w;
  else if (w - stuckAt > stuckFor) { stuckAt = w; stuckFor = Math.min(60000, stuckFor * 2); const to = lost || apart ? t : live ? Math.min(want, live.to) : want;
    if (st === -1 && p.loadVideoById && !p.isKick) p.loadVideoById({ videoId: state.vod.id, startSeconds: to }); // it gave up (an error of YouTube's): from anew
    else { if (!apart && !lost) p.seekTo(to, true); p.playVideo(); }
    quiet = w + 4000; look = null; }
  if (catching && w > quiet) {
    if (behind < .8 || (live && live.ahead < 1 && live.to - t < 3)) { catching = 0; apart = false; began = null; setRate(room.play.rate); quiet = w + 1000; osd("CAUGHT UP WITH THE ROOM"); }
    else if (!forRoom && rateSet) { rateSet = 0; catching = speed > room.play.rate ? (rateSet = speed) : 0; } // another speed was picked
    else { const r = speedFor(p.getAvailablePlaybackRates(), room.play.rate, catching); if (r) setRate(r); else { catching = 0; osd("NO FASTER SPEED HERE"); } }
  } else if (!apart && w > quiet) {
    if (room.play.playing !== on && st !== 3 && st !== 0) {
      if (room.play.playing) {
        waiting = true;
        if (w - asked > 3000) { asked = w; p.playVideo(); if (joined) quiet = w + 1000; }
      } else { p.pauseVideo(); quiet = w + 800; }
    }
    if (jumped && st === 1) { jumped = false; if (Math.abs(behind) < 8) late = Math.max(0, Math.min(3, late + behind * .5)); }
    let step = lost ? 1 : !on ? (Math.abs(behind) > (control() ? 2 : .6) ? "jump" : 1) : keepUp(behind, rateSet > 0 && rateSet !== room.play.rate);
    // The player the room goes by isn't pulled about: after a hiccup of its own it says where it is, and the others adjust.
    if (lead && control() && on && Math.abs(behind) < 15) { step = 1; if (Math.abs(behind) > 1 && st === 1) { tellPlay(look!); quiet = w + 1000; } }
    // At a live stream's edge there's nowhere to jump: faster, as long as enough has arrived to play.
    if (state.vod.live && p.isKick && behind > 0 && p.getDuration() - t < 15) step = 1;
    if (live && on && behind > 0 && step !== 1) step = live.ahead < 2 ? 1 : step === "jump" && live.to - t < 4 ? 1.25 : step;
    const rates = p.getAvailablePlaybackRates(), r = step === "jump" ? null : speedFor(rates, room.play.rate, room.play.rate * step);
    if (r && rates.includes(r) && speed !== r) setRate(r);
    if ((step === "jump" || r === null) && st !== 3 && (on || joined)) { const to = want + (on ? late : 0); p.seekTo(live ? Math.min(to, Math.max(want, live.to)) : to, true); jumped = on; quiet = w + 2500; if (rateSet) setRate(room.play.rate); }
    if (quiet > w) look = null;
  }
  drawBar();
}
/** Whether the person here did that, and not the player by itself: starting, loading, a live stream finding its
 * place and ads move it too. Yes right after a key or a click (main.ts's keys, the deck, the video itself), or
 * when it happens again soon after the room put it right (a headset's button, which pages don't hear of). */
let acted = 0, oddAt = 0;
function theirDoing(w: number): boolean {
  if (w - acted < 4000) return true;
  const again = w - oddAt < 12000 && w - oddAt > 1500 && w - inSince > 15000;
  oddAt = w;
  return again;
}
let inSince = 0; // when this tape started here with the room
/** Also a media key or the lock screen's (media.ts), and a click in YouTube's frame, which takes the focus (main.ts). */
export const youActed = (): void => { acted = Date.now(); };
function hearActs() {
  const mine = (e: Event) => { if (!(e.target as Element).closest?.("#room-panel, #room-bar, #side-tabs") && !(e instanceof KeyboardEvent && typing(e))) youActed(); };
  document.addEventListener("keydown", mine, true);
  document.addEventListener("pointerdown", mine, true);
}
function tellPlay(l: Look) {
  room!.play = { at: l.t, playing: l.on, rate: l.rate, ts: Date.now() + clock };
  send({ t: "play", at: l.t, playing: l.on, rate: l.rate });
}
let behind = 0; // seconds the room is ahead of here

// ---------- catching up with live ----------
// A live stream (YouTube's, or Kick's recording as it's written) that's being watched behind live: faster
// until it's at the newest moment. In a room it's for who has the remote, and takes the room along.
let liveRate = 0, liveRateAt = 0;
/** Seconds behind live, and how near counts as live; null: not a live stream. */
function behindLive(t: number): { s: number; near: number } | null {
  const live = onAir(), kick = !live && state.vod?.live && state.player?.isKick && state.ready;
  return live ? { s: live.to - t, near: 6 } : kick ? { s: (state.player!.getDuration() || t) - t, near: 32 } : null;
}
function liveCatch(t: number) {
  if (!liveRate) return;
  const l = behindLive(t), speed = l ? state.player!.getPlaybackRate() : 0;
  if (!l || (room && !control())) { liveRate = 0; return; }
  if (speed !== liveRate) { if (Date.now() - liveRateAt > 1500) liveRate = 0; return; } // another speed was picked
  if (l.s < l.near) { liveRate = 0; rateFor(1); osd("LIVE"); }
}
function setLive(r: number) { liveRate = r; liveRateAt = Date.now(); rateFor(r); state.player!.playVideo(); drawBar(); }
function goLive() {
  const p = state.player!;
  liveRate = 0; if (p.getPlaybackRate() !== 1) rateFor(1);
  p.seekTo(onAir()?.to ?? p.getDuration() - 15, true); p.playVideo();
}

function setRate(r: number) {
  if (rateSet === r && (Date.now() - rateAt < 1500 || state.player!.getPlaybackRate() === r)) return;
  if (!rateSet && state.player!.getPlaybackRate() === r) return;
  rateSet = r; rateAt = Date.now(); look = null;
  rateFor(r);
}
/** Plays faster until it's where the room is: from here, or from where the room began. */
function catchUp(from: number | null) {
  if (!room || !state.ready) return;
  const p = state.player!, base = room.play.rate, want = Math.max(stored("dvr:room-catch", 1.5), base + .25);
  apart = true; joined = true; look = null; quiet = Date.now() + 2500;
  catching = speedFor(p.getAvailablePlaybackRates(), base, want) ?? 0;
  if (from !== null) { behind = placeAt(room.play, Date.now() + clock) - from; p.seekTo(from, true); }
  began = null;
  if (catching) setRate(catching); else osd("NO FASTER SPEED HERE");
  p.playVideo();
  drawBar();
}
/** The next catching-up speed there is, round and round. */
function faster() {
  const can = SPEEDS.filter((r) => r > room!.play.rate && state.player!.getAvailablePlaybackRates().includes(r));
  if (!can.length) return;
  catching = can.find((r) => r > catching) ?? can[0]!;
  store("dvr:room-catch", catching);
  setRate(catching); drawBar();
}
function rejoin() {
  apart = false; catching = 0; look = null; quiet = 0; asked = 0;
  toTape();
  if (state.ready && room?.play.playing) state.player!.playVideo(); // within the click, which browsers want
  drawBar();
}

// ---------- the room on the page ----------
let lines: ReturnType<typeof feed>;
const say = (text: string) => lines.note(text);

let barFor = "";
type Key = [text: string, press: () => void, title?: string];
function drawBar() {
  const n = room?.people.length ?? 0;
  const since = room && began !== null && Date.now() < offerUntil && began >= (onAir()?.from ?? 0) && placeAt(room.play, Date.now() + clock) - began > 20 ? placeAt(room.play, Date.now() + clock) - began : 0;
  const first: Key = ["CATCH UP FROM THE START", () => catchUp(began), "Starts where the room started, and plays faster until you're where they are"];
  const join: Key = ["JOIN", () => { showSide("room"); if (account || $<HTMLInputElement>("room-name").value) void enter(); else $("room-name").focus(); }];
  const l = state.vod && state.ready && !invited && (!room || control()) ? behindLive(state.player!.getCurrentTime() || 0) : null, far = l && l.s > l.near + 14 ? l.s : liveRate ? l?.s ?? 0 : 0;
  const liveKey: Key = ["GO LIVE", goLive, room ? "Jump to the newest moment, with the room" : "Jump to the newest moment"];
  const next = () => { const i = SPEEDS.indexOf(liveRate); const r = SPEEDS[(i + 1) % SPEEDS.length]!; store("dvr:room-catch", r); setLive(r); };
  const [what, key, also]: [string, Key?, Key?] = invited && !room ? ["YOU'RE INVITED TO WATCH TOGETHER", join]
    : !room && !far ? [""]
    : room && !ws ? ["WATCHING TOGETHER · RECONNECTING…"]
    : room && catching ? [`CATCHING UP · ${about(behind)} BEHIND, THERE IN ${about(madeUpIn(behind, catching, room.play.playing ? room.play.rate : 0))}`, ["JUMP TO THEM", rejoin], [`${catching}×`, faster, "Another speed"]]
    : apart ? behind > 3 ? [`YOU'RE ON YOUR OWN, ${about(behind)} BEHIND THE ROOM`, ["REJOIN", rejoin, "Jump to where they are"], ["CATCH UP", () => catchUp(null), "Play faster until you're where they are"]]
      : ["YOU'RE ON YOUR OWN, NOT WITH THE ROOM", ["REJOIN", rejoin]]
    : waiting ? [since ? `THE ROOM IS PLAYING, ${about(since)} IN` : "THE ROOM IS PLAYING WITHOUT YOU", ["PLAY", rejoin], since ? first : undefined]
    : far && liveRate ? [`CATCHING UP WITH LIVE · ${about(far)} BEHIND, THERE IN ${about(madeUpIn(far, liveRate, 1))}`, liveKey, [`${liveRate}×`, next, "Another speed"]]
    : far ? [`${room ? `WATCHING TOGETHER · ${n} ${n === 1 ? "PERSON" : "PEOPLE"} · ` : ""}${about(far)} BEHIND LIVE`, liveKey, ["CATCH UP", () => setLive(stored("dvr:room-catch", 1.5)), "Play faster until it's live"]]
    : since ? [`YOU'RE WITH THE ROOM, ${about(since)} IN`, first]
    : !room ? [""] : [`WATCHING TOGETHER · ${n} ${n === 1 ? "PERSON" : "PEOPLE"}${control() ? "" : ` · ${room.people.find((p) => p.host)?.name.toUpperCase() ?? "THE HOST"} HAS THE REMOTE`}`];
  const sig = [what, key?.[0], also?.[0]].join("|");
  if (sig === barFor) return;
  barFor = sig;
  $("room-bar").hidden = !what;
  $("room-bar").classList.toggle("call", !!key && !catching && !(since && !waiting && !apart) && !(far && !apart && !waiting));
  $("room-bar-what").textContent = what;
  for (const [id, k] of [["room-bar-key", key], ["room-bar-also", also]] as const) { const b = $(id); b.hidden = !k; b.textContent = k?.[0] ?? ""; b.title = k?.[2] ?? ""; b.onclick = k?.[1] ?? null; }
}
function drawTab() {
  $("ptab-room").textContent = unread ? `ROOM ${unread > 99 ? "99+" : unread}` : "ROOM";
  $("ptab-room").classList.toggle("new", unread > 0);
}
/** From showSide: the tab was opened (or another was). */
export function roomShown(shown: boolean): void {
  if (!shown) return;
  unread = 0; drawTab();
  if (account === undefined) void whoAmI();
  lines.toEnd();
}
async function whoAmI() {
  account = null;
  const r = await fetch(SERVER + "me", { credentials: "same-origin", cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ user: string | null }>) : null)).catch(() => null);
  account = r?.user ?? null;
  draw();
}

function draw() {
  $("room-start").hidden = !!room; $("room-in").hidden = !room;
  drawTab(); drawBar();
  if (!room) {
    $("room-go").textContent = invited ? "JOIN" : "START A ROOM";
    $("room-what").textContent = invited ? "Somebody sent you this link to watch with them: the same moment, and a chat of your own."
      : "Watch this with someone. You get a link to send; whoever opens it sees the same moment, and you talk in a chat of your own.";
    const mustSign = !account && (!invited || onlySigned); // making one takes an account (the server checks)
    $("room-go").hidden = mustSign;
    $("room-signin").textContent = mustSign ? `SIGN IN WITH DESTINY.GG TO ${invited ? "JOIN" : "START A ROOM"}` : "OR SIGN IN WITH DESTINY.GG";
    $("room-signin").classList.toggle("go", mustSign);
    $("room-name-box").hidden = !!account || mustSign;
    $("room-as").hidden = !account; $("room-as").textContent = account ? `You join as ${account}.` : "";
    $("room-signin").hidden = !!account;
    const next = location.pathname + location.search;
    $<HTMLAnchorElement>("room-signin").href = `${SERVER}login?next=${encodeURIComponent(invited ? `${location.pathname}?room=${invited}` : next.length < 500 ? next : "/dgg-dvr/")}`;
    return;
  }
  const host = !!me()?.host;
  $("room-split").setAttribute("aria-pressed", String(split)); $("room-split").hidden = !!state.vod?.noChat;
  const say = $<HTMLTextAreaElement>("room-say"), mute = !!me()?.guest && room.guests !== "talk";
  say.disabled = mute; say.placeholder = mute ? "Only signed-in people can talk here" : `Write something ${me()?.name ?? ""} ...`;
  $("room-talk").hidden = !mute;
  $<HTMLAnchorElement>("room-talk").href = `${SERVER}login?next=${encodeURIComponent(`${location.pathname}?room=${room.id}`)}`;
  $("room-guests-box").hidden = !host; $<HTMLSelectElement>("room-guests").value = room.guests;
  drawPeople();
}
/** Who's here, in destiny.gg's sections: who has the room, who's signed in, guests. */
function drawPeople() {
  if (!room) return;
  const host = !!me()?.host, all = room.people, find = $<HTMLInputElement>("room-people-find").value.trim().toLowerCase();
  const found = all.filter((p) => p.name.toLowerCase().includes(find)).sort((a, b) => +b.control - +a.control || a.name.localeCompare(b.name));
  $("room-count").textContent = find ? `Users (${found.length} out of ${all.length})` : `Users (${all.length})`;
  const sections: [string, Person[]][] = [["Host", found.filter((p) => p.host)], ["User", found.filter((p) => !p.host && !p.guest)], ["Guest", found.filter((p) => !p.host && p.guest)]];
  $("room-people-list").replaceChildren(...sections.filter(([, l]) => l.length).map(([title, l]) => {
    const box = document.createElement("section"), h = document.createElement("h4"), ul = document.createElement("ul");
    h.textContent = `${l.length} ${title}${l.length === 1 ? "" : "s"}`;
    ul.append(...l.map((p) => {
      const li = document.createElement("li"), name = document.createElement("button");
      const key = (text: string, title: string, go: () => void) => { const b = document.createElement("button"); b.type = "button"; b.className = "act"; b.textContent = text; b.title = title; b.onclick = go; return b; };
      name.type = "button"; name.className = "who"; name.textContent = p.name + (p.id === room!.you ? " (you)" : "");
      name.title = "Show only their messages"; name.setAttribute("aria-pressed", String(lines.focused(p.name)));
      name.onclick = () => { lines.focus(p.name); drawPeople(); };
      li.append(name);
      if (p.control && !p.host) { const s = document.createElement("span"); s.className = "tag"; s.textContent = "REMOTE"; s.title = "Can play, pause and move the video"; li.append(s); }
      if (host && p.id !== room!.you) {
        const acts = document.createElement("div");
        acts.append(key(p.control ? "TAKE REMOTE" : "GIVE REMOTE", p.control ? "They follow the room again" : "They can play, pause and move the video too", () => send({ t: "grant", on: !p.control, id: p.id })));
        if (!p.guest) acts.append(key("MAKE HOST", "Hand the room over: they decide who stays and who has the remote", () => send({ t: "host", id: p.id })));
        acts.append(key("REMOVE", "They leave, and can't come back", () => send({ t: "remove", id: p.id })));
        li.append(acts);
      }
      return li;
    }));
    box.append(h, ul);
    return box;
  }));
}

async function enter() {
  $("room-error").textContent = "";
  const name = account ?? $<HTMLInputElement>("room-name").value.trim();
  if (!name) { $("room-error").textContent = WHY.name!; $("room-name").focus(); return; }
  if (!account) store("dvr:room-name", name);
  if (state.ready && invited) state.player!.playVideo(); // the click counts for the player too
  if (invited) {
    const keys = stored<Record<string, string>>("dvr:rooms", {});
    ticket = { id: invited, name, ...(keys[invited] ? { key: keys[invited] } : {}) };
  } else {
    if (!state.vod) return;
    const key = b64(crypto.getRandomValues(new Uint8Array(24))), id = await idOf(key);
    const keys = Object.entries(stored<Record<string, string>>("dvr:rooms", {})).slice(-9);
    store("dvr:rooms", Object.fromEntries([...keys, [id, key]])); // its host can open it again
    ticket = { id, key, name };
  }
  connect();
}
function leave(tell = true) {
  ticket = null; clearTimeout(retry);
  const s = ws; ws = null; s?.close();
  const was = room;
  openMenu(null);
  if (rateSet && state.ready) setRate(was?.play.rate ?? 1);
  room = null; apart = joined = waiting = false; catching = rateSet = 0; began = null; moving = ""; look = null;
  try { sessionStorage.removeItem("dvr:room"); } catch { /* storage off */ }
  if (tell) { invited = null; if (was) osd("LEFT THE ROOM"); }
  draw();
  showSide("room");
  if (state.vod && route() === "player") setAddress(shareUrl(state.ready ? state.player!.getCurrentTime() || 0 : state.openAt));
}

/** From playerRoute: the address has a room in it. */
export function roomRoute(id: string | null): void {
  if (!id || !/^[\w-]{12}$/.test(id) || room?.id === id || ticket?.id === id) return;
  if (room) leave();
  invited = id;
  let t: Ticket | null = null;
  try { t = JSON.parse(sessionStorage.getItem("dvr:room") ?? "null") as Ticket | null; } catch { /* storage off */ }
  showSide("room");
  if (t?.id === id) { ticket = t; connect(); } // a reload
  draw();
}

export function initRoom(): void {
  hearActs();
  lines = feed($("room-lines"), {
    you: () => me() ?? null,
    names: () => new Set(room?.people.map((p) => p.name.toLowerCase())),
  }, (end) => $("room-in").classList.toggle("up", !end));
  const times = (on: boolean) => { $("room-in").classList.toggle("times", on); $("room-times").setAttribute("aria-pressed", String(on)); };
  times(stored("dvr:room-times", false));
  $("room-times").onclick = () => { const on = !$("room-in").classList.contains("times"); store("dvr:room-times", on); times(on); focusBox(); };
  $("room-more").onclick = () => { lines.toEnd(); focusBox(); };
  $("room-people-find").oninput = drawPeople;
  split = stored("dvr:room-split", false);
  $<HTMLInputElement>("room-name").value = storedText("dvr:room-name", "");
  $("ptab-room").onclick = () => showSide("room");
  $<HTMLFormElement>("room-start").onsubmit = (e) => { e.preventDefault(); void enter(); };
  $("room-invite").onclick = () => { void copy(`${location.origin}/r/${room!.id}`, "Invite copied"); };
  $<HTMLSelectElement>("room-guests").onchange = (e) => { const v = (e.target as HTMLSelectElement).value; store("dvr:room-guests", JSON.stringify(v)); send({ t: "guests", guests: v }); };
  $("room-leave").onclick = () => leave();
  $("room-split").onclick = () => { split = !split; store("dvr:room-split", split); showSide("room"); draw(); };
  initInput((text) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) { lines.note("Not connected right now: your message is still in the box.", true); return false; }
    send({ t: "say", text }); lines.toEnd();
    return true;
  });
  setInterval(() => { if (room) send({ t: "ping", c: Date.now() }); bestPing += 50; }, 20000);
  draw();
}
