// destiny.gg chat replayed beside the video: from vyneer.me/tools/logs in 30-minute pieces,
// drawn the way destiny.gg's chat draws it, with the emotes and flairs of the moment watched.
import type { ChatMessage } from "../lib/types";
import { EmoteHistory, HIST, type HistoryIndex, type HistoryNames } from "../lib/emotes";
import { shortLink } from "../lib/links";
import { fmt, iso, pad2 } from "../lib/time";
import { prefZone, stamp, zoneParts } from "../lib/zones";
import { says } from "../lib/chatwords";
import { linkTag, mentionedWords, spoilerParts, type LinkTag } from "../lib/chattext";
import { $ } from "../ui/dom";
import { now, state, vod, video, wall } from "./state";
import { icon } from "../ui/display";
import { copy, status } from "./deck";
import { toast } from "./chapters";
import { asks, clockOf, cutChat, gapText, gaps, stretches, type Cut, type Gap } from "../lib/cuts";
import { EVENTS_FROM, amountStep, daysOf, dollars, isGuest, isMod, tierName, ttsUrl, withEvents, type EventRow } from "../lib/events";
import { addToHeat, resetHeat } from "./heat";
import { kickOpened } from "./kick";
import { shareUrl } from "./main";

const LOGS = "https://vyneer.me/tools/logs";
export const PIECE = 1800; // seconds of chat per request
const KEEP = 400; // lines kept in the chat list

// ---------- emotes and flairs as they were ----------
// Chat shows the versions in force at the moment being watched, switching when the replay
// crosses a change (lib/emotes.ts).
interface Flair { name: string; label?: string; color?: string; priority: number; hidden?: boolean; image?: { url: string }[] }
let hist: EmoteHistory | null = null;
let flairs = new Map<string, Flair>();
const flairMaps = new Map<string, Map<string, Flair>>();
let flairFile: string | null = null, since = Infinity, until = -Infinity;

/** data/emote-history's two index files, once. */
let historyLoad: Promise<void> | null = null;
export function loadHistory(): Promise<void> {
  const get = <T>(path: string) => fetch(path).then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(`${path}: ${r.status}`))));
  historyLoad ??= Promise.all([get<HistoryIndex>(HIST + "index.json"), get<HistoryNames>(HIST + "emote-names.json")])
    .then(([index, names]) => {
      hist = new EmoteHistory(index, names);
      state.last = null; // drawn again with emotes
      if (state.vod && state.vod.start) stylesAt(wall(now()));
    });
  return historyLoad;
}

// Most words were never an emote: that's looked up once per word, not matched against every name.
const never = new Map<string, boolean>();
export const emoteAt = (word: string, ts: number) => {
  if (!hist) return null;
  const name = word.split(":", 1)[0]!;
  let no = never.get(name);
  if (no === undefined) never.set(name, (no = !hist.names.has(name)));
  return no ? null : hist.emoteAt(word, ts);
};
/** The emote history is in (emoteAt answers). */
export const emotesKnown = () => !!hist;

// A new <link> loads beside the old one, which goes once it's in: no moment without emotes.
function swapStyle(id: string, href: string) {
  const old = $<HTMLLinkElement>(id);
  if (old.getAttribute("href") === href) return;
  if (!old.getAttribute("href")) { old.setAttribute("href", href); return; }
  const next = old.cloneNode() as HTMLLinkElement;
  next.removeAttribute("id");
  next.onload = next.onerror = () => { old.remove(); next.id = id; };
  next.setAttribute("href", href);
  old.after(next);
}
async function loadFlairs(file: string) {
  if (!flairMaps.has(file)) {
    const list: Flair[] = await fetch(HIST + file).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    const map = new Map<string, Flair>();
    for (const f of list) {
      // Image links in the export are relative to its root; lost ones keep the CDN's address.
      for (const im of f.image || []) if (im.url && !/^https?:/.test(im.url)) im.url = HIST + im.url;
      map.set(f.name, f);
    }
    flairMaps.set(file, map);
  }
  if (flairFile !== file || flairs === flairMaps.get(file)) return;
  flairs = flairMaps.get(file)!;
  state.last = null; // the next tick draws the last two minutes again, with these flairs
}
// Called as the replay plays; does anything only when ts leaves the span the current versions share.
const STYLE_KEYS = ["emotes/emotes.css", "flairs/flairs.css", "flairs/flairs.json"];
function stylesAt(ts: number) {
  if (!hist || (ts >= since && ts < until)) return;
  const [emotes, flairCss, flairJson] = STYLE_KEYS.map((k) => hist!.inForce(k, ts));
  [since, until] = hist.span(STYLE_KEYS, ts);
  if (emotes) swapStyle("emote-css", HIST + emotes.file);
  if (flairCss) swapStyle("flair-css", HIST + flairCss.file);
  if (flairJson && flairJson.file !== flairFile) { flairFile = flairJson.file; void loadFlairs(flairJson.file); }
}

// ---------- the pieces ----------
interface LogLine { username: string; message: string; features?: string }
// A piece that reached the present when it loaded (a live stream) is asked again while playback
// is in it, every REFRESH ms, so chat keeps coming. partial: piece -> when it last loaded.
const REFRESH = 15000;
const partial = new Map<number, number>();
// Everyone who wrote in the chat loaded for this tape (lower case): a word that's one of them is a
// mention, a link to the conversation between the two (chatters.ts).
const nicks = new Set<string>();
let refreshing = -1;

// Deaths, donations, gifts, pins and bans (lib/events.ts), a file a day, once each. None: chat as it was.
const json = <T>(path: string, none: T): Promise<T> => fetch(path).then((r) => (r.ok ? (r.json() as Promise<T>) : none)).catch(() => none);
let eventDays: Promise<string[]> | null = null;
const dayFiles = new Map<string, Promise<EventRow[]>>();
async function eventsOf(from: number, to: number): Promise<EventRow[]> {
  if (to < EVENTS_FROM) return [];
  eventDays ??= json<string[]>("data/events/days.json", []);
  const have = await eventDays;
  const got = await Promise.all(daysOf(from, to).filter((d) => have.includes(d)).map((d) => {
    if (!dayFiles.has(d)) dayFiles.set(d, json<EventRow[]>(`data/events/${d}.json`, []));
    return dayFiles.get(d)!;
  }));
  return got.flat();
}
function fetchPiece(i: number): Promise<ChatMessage[]> {
  const from = vod().start! + i * PIECE, to = from + PIECE, asked = Date.now(), cuts = vod().cuts;
  if (cuts) return cutPiece(i, cuts);
  return fetchChat(from, to).then((list) => { if (to > asked / 1000 - 60) partial.set(i, asked); else partial.delete(i); return list; });
}
/** A piece of a video cut from streams: what was said in the moments it shows, one request after the other. */
async function cutPiece(i: number, cuts: Cut[]): Promise<ChatMessage[]> {
  const a = i * PIECE, list = stretches(cuts, a, a + PIECE), all: ChatMessage[] = [], map = state.pieces;
  const out = gaps(cuts).filter((g) => g.at >= a && g.at < a + PIECE && g.skip > 0 && g.skip <= LEFT_OUT);
  for (const [from, to] of asks([...list, ...out], PIECE)) all.push(...await fetchChat(from, to));
  if (state.pieces === map) for (const g of out) leftOut.set(g.at, all.filter((m) => m.ts >= g.from && m.ts < g.to && !(m.event && isMod(m.event.kind))));
  return cutChat(list, all);
}
// Where such a video was cut, chat has a line saying how much was; up to LEFT_OUT s, a click shows what chat said in it.
const LEFT_OUT = 600;
const leftOut = new Map<number, ChatMessage[]>(); // by the second of the video
interface CutLine extends Gap { ts: number }
function cutLines(a: number, b: number): CutLine[] { // as between()
  const cuts = state.vod?.cuts;
  return cuts ? gaps(cuts).map((g) => ({ ...g, ts: clockOf(cuts) + g.at })).filter((g) => g.ts > a && g.ts <= b) : [];
}
function cutLine(g: CutLine): HTMLLIElement {
  const li = document.createElement("li"), msgs = leftOut.get(g.at) ?? [], what = gapText(g, (ts) => stamp(ts).slice(0, 10));
  li.className = "cut";
  if (!msgs.length) { li.textContent = what; return li; }
  const b = document.createElement("button"), label = `${what} · ${msgs.length} ${msgs.length === 1 ? "MESSAGE" : "MESSAGES"}`;
  let shown: HTMLElement[] = [];
  const draw = () => { b.textContent = `${label} ${shown.length ? "▾" : "▸"}`; b.setAttribute("aria-expanded", String(!!shown.length)); b.title = shown.length ? "Hide them again" : "Show what chat said in the part that was cut"; };
  b.type = "button"; draw();
  b.onclick = () => {
    if (shown.length) { shown.forEach((x) => x.remove()); shown = []; }
    else { shown = msgs.map((m) => { const x = line({ ...m, ts: g.ts }); x.classList.add("was-cut"); return x; }); li.after(...shown); }
    draw(); follows();
  };
  li.append(b);
  return li;
}
function fetchChat(from: number, to: number): Promise<ChatMessage[]> {
  const events = eventsOf(from, to);
  return fetch(`${LOGS}?from=${iso(from)}&to=${iso(to)}`)
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, LogLine[]>>) : Promise.reject(new Error(String(r.status)))))
    .then(async (body) => {
      const list: ChatMessage[] = [];
      for (const [sec, msgs] of Object.entries(body)) {
        const ts = +sec;
        if (ts < from || ts >= to) continue;
        msgs.forEach((m, n) => list.push({
          ts, n, nick: m.username, text: m.message,
          flairs: (m.features || "").replace(/[{}[\]"]/g, "").split(",").filter(Boolean),
        }));
      }
      list.sort((a, b) => a.ts - b.ts || a.n - b.n);
      return withEvents(list, await events, from, to);
    });
}
function piece(i: number): Promise<ChatMessage[]> {
  const have = state.pieces.get(i);
  if (have) return Promise.resolve(have);
  const map = state.pieces;
  const p = fetchPiece(i)
    .then((list) => {
      if (state.pieces === map) { map.set(i, list); addToHeat(list); for (const m of list) if (!isGuest(m)) nicks.add(m.nick.toLowerCase()); } // not if the tape changed since
      return list;
    })
    .catch((e) => { if (map.get(i) === p) map.delete(i); throw e; });
  state.pieces.set(i, p);
  return p;
}
/** A live piece again, in the background; the old one stays in place until the new one is in. */
function refresh(i: number) {
  const at = partial.get(i);
  if (at === undefined || Date.now() - at < REFRESH || refreshing === i || !loaded(i)) return;
  const map = state.pieces;
  refreshing = i;
  fetchPiece(i).then((list) => { if (state.pieces === map) map.set(i, list); }, () => partial.set(i, Date.now()))
    .finally(() => { if (refreshing === i) refreshing = -1; });
}
export const pieceOf = (ts: number) => Math.floor((ts - vod().start!) / PIECE);
const loaded = (i: number) => Array.isArray(state.pieces.get(i));

/** Every piece loaded so far, for search. */
export function loadedPieces(): { have: number; of: number; all: ChatMessage[] } {
  const n = Math.ceil(vod().duration / PIECE) + 1, all: ChatMessage[] = [];
  let have = 0;
  for (let i = 0; i < n; i++) { const p = state.pieces.get(i); if (Array.isArray(p)) { have++; all.push(...p); } }
  return { have, of: n, all };
}

// Everything, one piece at a time, for the activity strip.
async function loadAll(gen: number) {
  const n = Math.ceil(vod().duration / PIECE) + 1;
  if (vod().duration > 2 * 86400) return; // a stream that never ends: only the chat around where it plays
  for (let i = 0; i < n && gen === state.loadGen; i++) {
    if (loaded(i)) continue;
    try { await piece(i); } catch { /* retried when playback reaches it */ }
    status();
    await new Promise((r) => setTimeout(r, 400));
  }
}

function between(a: number, b: number): ChatMessage[] { // messages with a < ts <= b, from loaded pieces
  const out: ChatMessage[] = [];
  for (let i = pieceOf(a + 1); i <= pieceOf(b); i++) {
    const list = state.pieces.get(i);
    if (!Array.isArray(list)) continue;
    for (const m of list) if (m.ts > a && m.ts <= b) out.push(m);
  }
  return out;
}

// ---------- rendering ----------
// Lines are built the way destiny.gg's chat-gui builds them, so the site's emotes.css (which places
// emotes over the line above, pairs neighbours and dresses combos) styles them exactly as on the site:
//   li.msg-chat.msg-user.<flairs>[data-username] > span.features, a.user, span.ctrl, span.text > div.emote.NAME
//   li.msg-chat.msg-emote[data-combo][data-combo-group] > span.text > div.emote, span.chat-combo
export function emoteEl(name: string) {
  const d = document.createElement("div");
  d.className = "emote " + name; d.title = name; d.textContent = name;
  d.setAttribute("role", "img"); d.setAttribute("aria-label", name);
  return d;
}
// A message saying NSFW, NSFL or SPOILERS marks its links (chat-gui's nsfw-link etc.: a dashed
// underline in red, yellow or pink); ||text|| is hidden until clicked.
const TAG_TITLE: Record<string, string> = { nsfw: "Marked NSFW", nsfl: "Marked NSFL", spoilers: "Marked as spoilers" };
function renderText(text: string, ts: number, who = nicks) {
  const outer = document.createElement("span");
  outer.className = "text";
  let el = outer;
  if (text.startsWith(">")) { el = document.createElement("span"); el.className = "greentext"; outer.append(el); }
  const tag = linkTag(text);
  spoilerParts(text).forEach((part, i) => {
    if (!(i % 2)) { words(el, part, ts, tag, who); return; }
    const sp = document.createElement("span");
    sp.className = "spoiler"; sp.title = "Spoiler: click to show";
    words(sp, part, ts, tag, who);
    el.append(sp);
  });
  return outer;
}
function words(el: HTMLElement, text: string, ts: number, tag: LinkTag, who: Set<string>) {
  for (const [i, word] of text.split(/(\s+)/).entries()) {
    if (i % 2) { el.append(word); continue; }
    const em = emoteAt(word, ts), nm = em ? null : /^@?([A-Za-z0-9_]{3,})[^A-Za-z0-9_]*$/.exec(word);
    if (em) el.append(emoteEl(em));
    else if (nm && who.has(nm[1]!.toLowerCase())) {
      const a = document.createElement("a");
      a.className = "mention"; a.dataset.nick = nm[1]!.toLowerCase(); a.textContent = word;
      a.title = `Show the conversation with ${nm[1]}`;
      el.append(a);
    }
    else if (/^https?:\/\/\S+$/i.test(word)) {
      const a = document.createElement("a");
      a.className = "externallink" + (tag ? ` ${tag}-link` : ""); a.href = word; a.textContent = word; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
      if (tag) a.title = TAG_TITLE[tag]!;
      el.append(a);
    } else el.append(word);
  }
}
const dayTime = (u: number) => { const p = zoneParts(u, prefZone()); return `${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}`; };
function timeEl(m: ChatMessage, li: HTMLElement) {
  const t = document.createElement("time");
  const vt = video(m.ts);
  // Chat alone: the time of day it was said (the chosen zone), as the clock shows; otherwise the video's time.
  t.className = "time"; t.textContent = vod().clock ? dayTime(m.ts) : fmt(vt);
  t.title = "Copy a link to this message";
  t.onclick = () => copy(shortLink(shareUrl(Math.ceil(vt), li.dataset.key)), "Message link copied");
  return t;
}
function line(m: ChatMessage) {
  const li = document.createElement("li");
  li.dataset.key = `${m.ts}-${m.nick}`;
  li.dataset.username = isGuest(m) ? `(guest) ${m.nick.toLowerCase()}` : m.nick.toLowerCase(); // a typed name is nobody's
  li.className = ["msg-chat", "msg-user", ...m.flairs.filter((f) => /^[\w-]+$/.test(f))].join(" ");
  if (li.dataset.username === "destiny") li.classList.add("msg-destiny");
  const tag = linkTag(m.text);
  if (tag === "nsfw" || tag === "nsfl") li.classList.add(`msg-${tag}`); // the ⚙ menu can hide these
  const named = mentionedWords(m.text, m.nick);
  if (named.length) li.dataset.mentioned = named.join(" "); // harsh hiding (chatters.ts)
  li.append(timeEl(m, li));
  if (m.event) { eventLine(li, m); return li; }
  if (m.pinned) {
    const p = document.createElement("span");
    p.className = "pin"; p.textContent = "PINNED"; p.title = "A moderator pinned this over chat";
    li.classList.add("msg-pinned"); li.append(p);
  }
  const ctrl = document.createElement("span");
  ctrl.className = "ctrl"; ctrl.textContent = ": ";
  li.append(...nameOf(m), ctrl, renderText(m.text, m.ts));
  if (state.focus && li.dataset.key === state.focus) li.classList.add("hl");
  return li;
}
/** A name as chat shows it: its flairs, then the name in the colour of the first that has one. */
function nameOf(m: ChatMessage): [HTMLElement, HTMLElement] {
  let color: string | null = null, best = Infinity;
  const features = document.createElement("span");
  features.className = "features";
  for (const name of m.flairs) {
    const f = flairs.get(name);
    if (!f) continue;
    if (f.color && f.priority < best) { best = f.priority; color = f.color; }
    if (!f.hidden && f.image && f.image[0]) {
      const img = new Image();
      img.src = f.image[0].url; img.alt = ""; img.title = f.label ?? ""; img.className = "flair";
      features.append(img);
    }
  }
  const user = document.createElement("a");
  user.className = "user"; user.textContent = m.nick;
  if (color) user.style.color = color;
  return [features, user];
}

// ---------- events, as chat-gui words and frames them ----------
function eventLine(li: HTMLElement, m: ChatMessage) {
  const e = m.event!;
  if (isMod(e.kind)) { li.classList.add("msg-mod"); li.append(m.text); return; }
  li.classList.add("msg-event", `msg-${e.kind}`);
  if (e.kind === "death") { li.append(...nameOf(m), " ", renderText(m.text, m.ts)); return; }
  const top = document.createElement("div"), info = document.createElement("span");
  top.className = "event-top";
  info.append(...(isGuest(m) ? guestName(m) : nameOf(m)), e.kind === "donation" ? ` donated ${dollars(e.cents)}`
    : e.kind === "sub" ? ` is now a ${tierName(e.tier)} subscriber${e.streak ? `, ${e.streak} ${e.streak > 1 ? "months" : "month"} in a row` : ""}`
    : e.kind === "gifts" ? ` gifted ${e.count} ${tierName(e.tier)} ${e.count > 1 ? "subs" : "sub"} to the community` : " gifted ");
  if (e.kind === "gift") {
    const to = document.createElement("a");
    to.className = "mention"; to.dataset.nick = e.to.toLowerCase(); to.textContent = e.to;
    info.append(to, ` a ${tierName(e.tier)} subscription`);
  }
  top.append(li.querySelector("time")!, info);
  li.append(top);
  if (e.kind === "donation") { li.dataset.amount = String(amountStep(e.cents)); if (e.clip) top.append(ttsKey(e.clip)); }
  if (m.text) { const p = document.createElement("div"); p.className = "event-text"; p.append(renderText(m.text, m.ts)); li.append(p); }
}
// A donor who wasn't signed in: a person with a question mark where the flairs go, and the name as
// plain text, in no colour and linked to nobody. Hover says why; a tap does on phones.
function guestName(m: ChatMessage, why = `Not signed in: this donor typed the name "${m.nick}" themselves, so it may not be who it says.`): HTMLElement[] {
  const b = document.createElement("button"), name = document.createElement("span");
  b.type = "button"; b.className = "guest"; b.title = why; b.setAttribute("aria-label", why); b.innerHTML = icon("guest", 16);
  b.onclick = () => toast(why, null);
  name.className = "guest-name"; name.textContent = m.nick; name.title = why;
  return [b, name];
}
// A donation read out: destiny.gg keeps each recording, and its own chat has this key too. One at a time.
let tts: HTMLAudioElement | null = null, ttsOff = () => {};
function ttsKey(clip: string) {
  const b = document.createElement("button");
  const idle = () => { b.textContent = "PLAY TTS"; b.classList.remove("on"); };
  b.type = "button"; b.className = "tts"; b.title = "Hear this donation as it was read out"; idle();
  b.onclick = () => {
    const mine = b.classList.contains("on");
    ttsOff();
    if (mine) return;
    const a = (tts ??= new Audio());
    a.onended = ttsOff = () => { a.pause(); idle(); ttsOff = () => {}; };
    a.src = ttsUrl(clip);
    a.volume = state.ready && !state.player!.isMuted() ? Math.max(.2, state.player!.getVolume() / 100) : 1;
    b.textContent = "STOP TTS"; b.classList.add("on");
    a.play().catch((err: Error) => {
      if (err.name === "AbortError") return; // another was started, or stopped
      ttsOff();
      const l = document.createElement("a"); // it won't play here: where it is
      l.className = "tts"; l.href = ttsUrl(clip); l.target = "_blank"; l.rel = "noopener noreferrer"; l.textContent = "OPEN TTS";
      b.replaceWith(l);
    });
  };
  return b;
}

// Combos: the same lone emote from several messages in a row folds into one line that counts up,
// "N X HITS", then "C-C-C-COMBO" once a different message breaks it (as chat-gui does).
interface Combo { emote: string; li: HTMLElement; time: Element | null; count: number; done: boolean }
const loneEmote = (m: ChatMessage) => { if (m.event) return null; const w = m.text.trim(); return /\s/.test(w) ? null : emoteAt(w, m.ts); };
const comboGroup = (n: number) => (n >= 50 ? "x50" : n >= 30 ? "x30" : n >= 20 ? "x20" : n >= 10 ? "x10" : n >= 5 ? "x5" : "x2");
let combo: Combo | null = null, lastLone: { emote: string; li: HTMLElement } | null = null;
function drawCombo(c: Combo) {
  const g = comboGroup(c.count);
  c.li.className = "msg-chat msg-emote" + (c.li.classList.contains("hl") ? " hl" : "");
  c.li.dataset.combo = String(c.count); c.li.dataset.comboGroup = g;
  const text = document.createElement("span");
  text.className = "text"; text.append(emoteEl(c.emote));
  const tag = document.createElement("span");
  tag.className = `chat-combo ${g}${c.done ? " combo-complete" : ""}`;
  for (const [cls, t] of [["count", c.count], ["x", "X"], ["hit", "Hits"], ["combo", "C-C-C-COMBO"]] as const) {
    const i = document.createElement("i"); i.className = cls; i.textContent = String(t); tag.append(i);
  }
  c.li.replaceChildren(...(c.time ? [c.time] : []), text, tag);
}
function endCombo() { if (combo && !combo.done) { combo.done = true; drawCombo(combo); } combo = null; }

// ---------- another chat drawn the same way (the room's, room.ts) ----------
/** Emotes there are now, for finishing a word. */
export const emoteNames = (): string[] => { const t = Date.now() / 1000; return hist ? [...hist.names.keys()].filter((e) => hist!.emoteAt(e, t)) : []; };
// A room talks with today's emotes and flairs, while the page's stylesheets are the replayed moment's:
// today's own sheets, for the room only (@scope).
let today: Promise<Map<string, Flair>> | null = null;
function todaysLook(): Promise<Map<string, Flair>> {
  today ??= loadHistory().then(async () => {
    const [emotes, css, list] = STYLE_KEYS.map((k) => hist!.inForce(k, Date.now() / 1000));
    for (const v of [emotes, css]) if (v) {
      const text = await fetch(HIST + v.file).then((r) => (r.ok ? r.text() : ""));
      const dir = new URL(HIST + v.file, location.href), s = document.createElement("style");
      s.textContent = `@scope (#room-in) {\n${text.replace(/:root\b/g, ":scope").replace(/url\((["']?)(?!data:|https?:)([^"')]+)\1\)/g, (_, _q, path: string) => `url("${new URL(path, dir).href}")`)}\n}`;
      document.head.append(s);
    }
    const flairs = list ? await fetch(HIST + list.file).then((r) => (r.ok ? (r.json() as Promise<Flair[]>) : [])) : [];
    return new Map(flairs.map((f) => [f.name, f] as const));
  }).catch(() => { today = null; return new Map<string, Flair>(); });
  return today;
}
export interface FeedLine { from: string; name: string; guest: boolean; flairs?: string[]; text: string; ts: number }
/** Whose list it is, and the names in the room (lower case). */
export interface FeedFor { you(): { id: string; name: string } | null; names(): Set<string> }
/** A chat of its own in `ol`, as destiny.gg's: own messages and ones with your name stand out, somebody
 * talking on loses the name, a click on a name fades the others. ended: whether it follows the newest line. */
export function feed(ol: HTMLElement, who: FeedFor, ended: (end: boolean) => void) {
  let run: Combo | null = null, lone: { emote: string; li: HTMLElement } | null = null, stuck = true, last = "";
  let flairMap = new Map<string, Flair>();
  const focus = new Set<string>();
  const stick = (on: boolean) => { if (stuck !== on) { stuck = on; ended(on); } };
  ol.addEventListener("scroll", () => stick(ol.scrollHeight - ol.scrollTop - ol.clientHeight < 40));
  new ResizeObserver(() => { if (stuck) ol.scrollTop = ol.scrollHeight; }).observe(ol);
  const fade = () => { ol.classList.toggle("focus", focus.size > 0); for (const li of ol.children as HTMLCollectionOf<HTMLElement>) li.classList.toggle("in-focus", focus.has(li.dataset.username ?? "")); };
  const toggle = (name: string, only = false) => { const n = name.toLowerCase(); if (!focus.has(n)) focus.add(n); else if (!only) focus.delete(n); fade(); };
  ol.addEventListener("click", (e) => {
    const t = e.target as HTMLElement, sp = t.closest(".spoiler");
    if (sp && !t.closest("a[href]")) sp.classList.toggle("shown");
    else if (t.matches(".mention")) { toggle(t.closest("li")!.dataset.username ?? "", true); toggle(t.dataset.nick!); }
    else if (t.matches(".user, .guest-name")) toggle(t.textContent!);
    else if (focus.size && !t.closest("a, button")) { focus.clear(); fade(); }
  });
  const end = () => { if (run) { run.done = true; drawCombo(run); run = null; } };
  const put = (li: HTMLElement) => {
    ol.append(li);
    if (focus.has(li.dataset.username ?? "")) li.classList.add("in-focus");
    if (stuck) { while (ol.children.length > KEEP) ol.firstElementChild!.remove(); ol.scrollTop = ol.scrollHeight; }
  };
  const nameIn = (m: FeedLine): HTMLElement[] => {
    if (m.guest) return guestName({ ts: 0, n: 0, nick: m.name, text: "", flairs: [] }, `Not signed in: "${m.name}" is a name they typed themselves.`);
    const have = (m.flairs ?? []).map((f) => flairMap.get(f)).filter((f) => !!f), features = document.createElement("span"), user = document.createElement("a");
    features.className = "features";
    for (const f of have) if (!f.hidden) { const i = document.createElement("i"); i.className = `flair ${f.name}`; i.title = f.label ?? ""; features.append(i); }
    const colour = have.filter((f) => f.color).sort((a, b) => a.priority - b.priority)[0];
    user.className = `user ${colour?.name ?? ""}`; user.textContent = m.name;
    return features.children.length ? [features, user] : [user];
  };
  const draw = (m: FeedLine) => {
    const ts = Date.now() / 1000, w = m.text.trim(), e = /\s/.test(w) ? null : emoteAt(w, ts), you = who.you();
    if (e && run?.emote === e) { run.count++; drawCombo(run); last = ""; put(run.li); return; }
    if (e && lone?.emote === e) { run = { emote: e, li: lone.li, time: lone.li.querySelector("time"), count: 2, done: false }; drawCombo(run); delete lone.li.dataset.username; lone = null; last = ""; put(run.li); return; }
    end();
    const me = /^\/me\s+(?=\S)/i.exec(m.text), text = me ? m.text.slice(me[0].length) : m.text;
    const li = document.createElement("li"), t = document.createElement("time"), ctrl = document.createElement("span");
    li.className = "msg-chat msg-user"; li.dataset.username = m.name.toLowerCase();
    if (me) li.classList.add("msg-me");
    if (last === m.from) li.classList.add("msg-continue");
    if (m.from === you?.id) li.classList.add("msg-own");
    else if (you && says(text, you.name)) li.classList.add("msg-highlight");
    t.className = "time"; t.textContent = new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    ctrl.className = "ctrl"; ctrl.textContent = me ? " " : ": ";
    li.append(t, ...nameIn(m), ctrl, renderText(text, ts, who.names()));
    lone = e ? { emote: e, li } : null; last = m.from;
    put(li);
  };
  let waiting: FeedLine[] | null = null, ready = false; // until the emotes and flairs are known
  const start = () => { if (!ready) void todaysLook().then((f) => { flairMap = f; ready = true; const w = waiting ?? []; waiting = null; w.forEach(draw); }); };
  return {
    add(m: FeedLine) { if (ready) { draw(m); return; } (waiting ??= []).push(m); start(); },
    note(text: string, bad = false) { end(); lone = null; last = ""; const li = document.createElement("li"); li.className = bad ? "note bad" : "note"; li.textContent = text; put(li); },
    clear() { ol.textContent = ""; run = null; lone = null; last = ""; waiting = null; focus.clear(); fade(); stick(true); start(); },
    toEnd() { stick(true); ol.scrollTop = ol.scrollHeight; },
    /** Only this person's messages stand out; again: everyone's. */
    focus: (name: string) => toggle(name),
    focused: (name: string) => focus.has(name.toLowerCase()),
    /** Everything the look needs is in. */
    look: todaysLook,
  };
}

let lines: HTMLOListElement;
/** Whether chat follows the newest line (scrolled up: it stays put). */
export let pinned = true;

function append(msgs: ChatMessage[], cuts: CutLine[], reset: boolean) {
  if (reset) { lines.textContent = ""; combo = null; lastLone = null; }
  const frag = document.createDocumentFragment();
  const cutsTo = (ts: number) => { while (cuts.length && cuts[0]!.ts <= ts) { endCombo(); lastLone = null; frag.append(cutLine(cuts.shift()!)); } };
  for (const m of msgs) {
    cutsTo(m.ts);
    const lone = loneEmote(m);
    if (lone && combo && combo.emote === lone) { combo.count++; drawCombo(combo); continue; }
    if (lone && lastLone && lastLone.emote === lone) {
      combo = { emote: lone, li: lastLone.li, time: lastLone.li.querySelector("time"), count: 2, done: false };
      drawCombo(combo); lastLone = null; continue;
    }
    endCombo();
    const li = line(m);
    frag.append(li);
    lastLone = lone ? { emote: lone, li } : null;
  }
  cutsTo(Infinity);
  lines.append(frag);
  if (pinned) while (lines.children.length > KEEP) lines.firstElementChild!.remove();
  if (pinned) lines.scrollTop = lines.scrollHeight;
  const hl = state.focus && lines.querySelector("li.hl");
  if (reset && hl) { hl.scrollIntoView({ block: "center" }); pinned = false; $("resume").hidden = lines.hidden; }
}

export function note(text: string): void {
  const li = document.createElement("li");
  li.className = "note"; li.textContent = text;
  lines.append(li);
}
/** Just the video: no chat here, and why. */
export function noChat(): void {
  state.pieces = new Map(); state.last = null; state.loadGen++;
  clearChat(); resetHeat();
  note("No chat replay for this video. ADD CHAT under it brings destiny.gg's, by the time it went live.");
}
export function clearChat(): void { ttsOff(); lines.textContent = ""; }

/** From tick(): the chat up to the moment playing. */
export function chatTick(t: number): void {
  const at = wall(t);
  stylesAt(at);
  const jumped = state.last === null || at < state.last - 1 || at > state.last + 60;
  const need = jumped ? [pieceOf(at - 120), pieceOf(at)] : [pieceOf(at)];
  const missing = need.filter((i) => i >= 0 && !loaded(i));
  refresh(pieceOf(at));
  if (missing.length) {
    if (missing.some((i) => !state.pieces.has(i))) {
      lines.textContent = ""; note("Loading chat…");
      for (const i of missing) piece(i).catch(() => note("Couldn't load chat for this part. Retrying when you seek."));
    }
    state.last = null;
  } else if (jumped) {
    const msgs = between(at - 120, at).slice(-150); // jumped: show what came just before
    append(msgs, cutLines(msgs.length === 150 ? msgs[0]!.ts : at - 120, at), true);
    state.last = at;
  } else if (at > state.last!) {
    append(between(state.last!, at), cutLines(state.last!, at), false);
    state.last = at;
  }
}

/** Chat for the current tape: from where the video is now, then the rest in the background. */
export function beginChat(t: number): void {
  state.pieces = new Map(); state.last = null; state.loadGen++;
  partial.clear(); refreshing = -1; nicks.clear(); leftOut.clear(); ttsOff();
  resetHeat();
  stylesAt(wall(t || 0)); // the emotes and flairs of the moment, before the player is ready
  const v = vod();
  if (v.start! < 1654041600) note("vyneer.me's chat logs start in 2022, so there may be no chat for this stream.");
  const gen = state.loadGen;
  piece(pieceOf(wall(t || 0))).catch(() => {}).finally(() => loadAll(gen));
  if (v.kick) kickOpened(v); // its start may be known only now
  status();
}

/** Is the newest line in view? If not, chat stays where it is until RESUME. */
function follows() {
  pinned = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40;
  $("resume").hidden = pinned;
}

export function initChat(): void {
  lines = $<HTMLOListElement>("lines");
  lines.addEventListener("scroll", follows);
  lines.addEventListener("click", (e) => {
    const sp = (e.target as Element).closest(".spoiler");
    if (sp && !(e.target as Element).closest("a")) sp.classList.toggle("shown");
  });
  $("resume").onclick = () => { pinned = true; lines.scrollTop = lines.scrollHeight; $("resume").hidden = true; };
}
