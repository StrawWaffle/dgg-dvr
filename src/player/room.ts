// Watching together: a room by link, where play, pause and seeks are shared and people talk in a
// chat drawn like destiny.gg's. The server (auth/src/rooms.ts) keeps the room in memory only: where
// the tape is, who's there, the last messages. Its clock is the one everybody keeps to.
//
// Who has control moves the video for everyone; anybody else who touches it goes on by themselves
// until REJOIN. The ROOM tab has the chat, with the replayed chat above it if wanted.
import { placeAt, tapeKey, tapeQuery, touched, type Look, type Person, type Play, type Said } from "../lib/rooms";
import { $, store, stored, storedText } from "../ui/dom";
import { go, route } from "../ui/nav";
import { state } from "./state";
import { beginChat, emoteNames, feed } from "./chat";
import { says } from "../lib/chatwords";
import { calledYou, emotesAre, focusBox, initInput, openMenu, peopleHere, talked } from "./roominput";
import { showSide, sideShown } from "./chapters";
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
export const inRoom = (): boolean => !!room;
/** The room for the address bar, so a reload comes back to it. */
export const roomId = (): string | null => room?.id ?? invited;
/** The replayed chat shows above the room's. */
export const roomSplit = (): boolean => !!room && split;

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

type Msg = { t: "welcome"; room: string; you: string; back: string; tape: string; play: Play; said: Said[]; guests: Guests; people: Person[]; now: number }
  | { t: "people"; people: Person[]; guests?: Guests } | { t: "play"; play: Play; by: string } | { t: "tape"; tape: string; play: Play; by: string }
  | { t: "said"; said: Said } | { t: "note"; text: string } | { t: "no"; why: string } | { t: "pong"; c: number; now: number };
const WHY: Record<string, string> = {
  gone: "That room isn't open. It opens again when its host comes back.", removed: "The host removed you from this room.", out: "You can't join rooms here: this account or connection is banned from them.",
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
    if (!again) { joined = false; apart = false; setClipSpan(null); say(control() ? "The room is open. INVITE copies its link." : "You're in. The video follows the room."); }
    look = null;
    showSide("room");
    arriving = true; // the page's own tape may still be loading (a reload): roomTick goes to the room's
    if (state.vod) setAddress(shareUrl(state.ready ? state.player!.getCurrentTime() || 0 : state.openAt));
    draw();
    return;
  }
  if (!room) return;
  if (m.t === "people") { room.people = m.people; peopleHere(m.people.map((p) => p.name)); if (m.guests) room.guests = m.guests; draw(); }
  else if (m.t === "play") { room.play = m.play; if (m.by !== room.you && !apart) osd(m.play.playing ? "ROOM: PLAY" : "ROOM: PAUSE"); }
  else if (m.t === "tape") {
    const start = new URLSearchParams(m.tape).get("start");
    room.tape = m.tape; room.play = m.play;
    if (m.by !== room.you) {
      if (tapeKey(m.tape) !== (state.vod ? tapeKey(here()) : "")) { apart = false; toTape(); }
      else if (start && state.vod && !state.vod.start) { state.vod.start = +start; state.vod.startFrom = "hand"; beginChat(state.ready ? state.player!.getCurrentTime() || 0 : 0); }
    }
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
let moving = "", movingAt = 0; // the tape the room went to, while it opens here
let arriving = false;      // just in: the room's tape counts, whatever is here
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
  if (!room || !state.vod) return;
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
  // Its start time turned up here (typed, or from YouTube): the others' chat can play too.
  const known = new URLSearchParams(here()).get("start");
  if (known && control() && !new URLSearchParams(room.tape).get("start")) { room.tape = here(); send({ t: "tape", tape: room.tape, at: t }); }
  if (!state.ready) { drawBar(); return; }
  const p = state.player!, st = p.getPlayerState();
  const was = look, on = st === 1 ? true : st === 2 || st === 5 || st === 0 ? false : was?.on ?? false; // buffering: as it was
  look = { t, w, on, rate: p.getPlaybackRate() };
  const did = !!was && w > quiet && touched(was, look);
  if (did && on && !joined) { joined = true; if (room.play.playing) quiet = 0; else if (control()) tellPlay(look); }
  else if (did && !apart) {
    // A phone that went to sleep pauses its own video, not everybody's.
    if (control() && !(document.hidden && !on)) tellPlay(look); else apart = true;
  }
  if (on) joined = true;
  waiting = false;
  if (!apart && w > quiet) {
    const want = Math.min(placeAt(room.play, w + clock), Math.max(0, (p.getDuration() || Infinity) - 1));
    if (room.play.playing !== on && st !== 3 && st !== 0) {
      if (room.play.playing) {
        waiting = true;
        if (w - asked > 3000) { asked = w; p.playVideo(); if (joined) quiet = w + 1000; }
      } else { p.pauseVideo(); quiet = w + 800; }
    }
    if (p.getPlaybackRate() !== room.play.rate && p.getAvailablePlaybackRates().includes(room.play.rate)) { p.setPlaybackRate(room.play.rate); quiet = w + 800; }
    if (Math.abs(t - want) > (on ? 1.2 : .6) && st !== 3 && (on || joined)) { p.seekTo(want, true); quiet = w + 2500; }
    if (quiet > w) look = null;
  }
  drawBar();
}
function tellPlay(l: Look) {
  room!.play = { at: l.t, playing: l.on, rate: l.rate, ts: Date.now() + clock };
  send({ t: "play", at: l.t, playing: l.on, rate: l.rate });
}
function rejoin() {
  apart = false; look = null; quiet = 0; asked = 0;
  toTape();
  if (state.ready && room?.play.playing) state.player!.playVideo(); // within the click, which browsers want
  drawBar();
}

// ---------- the room on the page ----------
let lines: ReturnType<typeof feed>;
const say = (text: string) => lines.note(text);

let barFor = "";
function drawBar() {
  const n = room?.people.length ?? 0;
  const [what, key] = invited && !room ? ["YOU'RE INVITED TO WATCH TOGETHER", "JOIN"]
    : !room ? ["", ""]
    : !ws ? ["WATCHING TOGETHER · RECONNECTING…", ""]
    : apart ? ["YOU'RE ON YOUR OWN, NOT WITH THE ROOM", "REJOIN"]
    : waiting ? ["THE ROOM IS PLAYING WITHOUT YOU", "PLAY"]
    : [`WATCHING TOGETHER · ${n} ${n === 1 ? "PERSON" : "PEOPLE"}${control() ? "" : ` · ${room.people.find((p) => p.host)?.name.toUpperCase() ?? "THE HOST"} HAS THE REMOTE`}`, ""];
  if (what + key === barFor) return;
  barFor = what + key;
  $("room-bar").hidden = !what;
  $("room-bar").classList.toggle("call", !!key);
  $("room-bar-what").textContent = what;
  $("room-bar-key").textContent = key; $("room-bar-key").hidden = !key;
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
  $("room-split").setAttribute("aria-pressed", String(split));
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
  room = null; apart = joined = waiting = false; moving = ""; look = null;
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
  $("room-bar-key").onclick = () => { if (!room) { showSide("room"); if (account || $<HTMLInputElement>("room-name").value) void enter(); else $("room-name").focus(); } else rejoin(); };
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
