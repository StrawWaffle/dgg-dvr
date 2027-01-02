// What chat did, shown with the tape (lib/moments.ts reads it): a row of marks over the activity
// strip (nukes, polls, the moments an emote took over), the EMOTES key, which makes the strip count
// the people using the emotes picked instead of messages, and a card over chat while a poll or a
// nuke is on, or while a donation is read out. Nukes and emotes come from the chat already loaded, so marks turn up as it loads;
// polls from data/polls/<month>.json (scripts/polls.py) and read-outs from data/tts (scripts/tts.py), once per month asked for.
import type { ChatMessage } from "../lib/types";
import { SLOT, hitBy, monthsOf, nukeAt, nukesIn, peaks, pollAt, tallyEmotes, topEmotes, TTS_LAG, ttsAt, ttsParts, usersOf, type Nuke, type Peak, type PollRow, type Tally, type TtsRow } from "../lib/moments";
import { cutPolls, cutReads, stretches } from "../lib/cuts";
import { dollars } from "../lib/events";
import { wallAt } from "../lib/sync";
import { $ } from "../ui/dom";
import { icon } from "../ui/display";
import { playing, shown, state, video, vod, wall } from "./state";
import { emoteAt, emoteEl, emotesKnown, loadedPieces } from "./chat";
import { hideTip, redrawStrip, showTip } from "./heat";

const MARK = 24;      // px a mark takes
const LEAD = 15;      // an emote's moment plays from this long before it
const PICKS = 5;      // emotes counted together at most

let tally: Tally = new Map(), nukes: Nuke[] = [], polls: PollRow[] = [], reads: TtsRow[] = [], best: Peak[] = [];
let pieces: typeof state.pieces | null = null, read = new WeakSet<ChatMessage[]>(), lastLook = 0;
let picked: string[] = [], drawnFor = "", dismissed: unknown = null;
let pollsFor = "";

// ---------- polls and read-outs ----------
const get = <T>(path: string, none: T): Promise<T> => fetch(path).then((r) => (r.ok ? (r.json() as Promise<T>) : none)).catch(() => none);
/** data/<what>/<month>.json of these months, those there are; each fetched once. */
const files = new Map<string, Promise<unknown>>();
function once<T>(path: string, none: T): Promise<T> {
  if (!files.has(path)) files.set(path, get(path, none));
  return files.get(path) as Promise<T>;
}
async function monthly<T>(what: string, months: string[]): Promise<T[]> {
  const have = await once<string[]>(`data/${what}/months.json`, []);
  return (await Promise.all(months.filter((m) => have.includes(m)).map((m) => once<T[]>(`data/${what}/${m}.json`, [])))).flat();
}
async function loadPolls() {
  const v = vod(), key = `${v.id}|${v.start}|${Math.ceil(v.duration / 3600)}`;
  if (key === pollsFor) return;
  pollsFor = key;
  const from = wall(0), to = wall(v.duration);
  const cut = v.cuts && stretches(v.cuts); // a video cut from streams: only what it shows, where it shows it
  const months = cut ? [...new Set(cut.flatMap((s) => monthsOf(s.from - 3600, s.to)))] : monthsOf(from - 3600, to);
  const [p, r] = await Promise.all([monthly<PollRow>("polls", months), monthly<TtsRow>("tts", months)]);
  if (key !== pollsFor) return; // another tape since
  polls = cut ? cutPolls(cut, p) : p.filter(([a]) => a >= from && a <= to);
  reads = cut ? cutReads(cut, r, TTS_LAG) : r.filter(([a]) => a >= from - 300 && a <= to);
  drawnFor = "";
}

// ---------- reading the chat loaded so far ----------
function look() {
  if (state.pieces !== pieces) { // another tape
    pieces = state.pieces; read = new WeakSet(); tally = new Map(); nukes = []; best = []; polls = []; reads = []; pollsFor = "";
    dismissed = null; drawnFor = "";
    if (picked.length) pick([]);
  }
  void loadPolls();
  if (!emotesKnown()) return;
  let more = false;
  // A piece or two at a time, so a tape whose chat is all here already doesn't hold the page up.
  for (const list of state.pieces.values()) {
    if (!Array.isArray(list) || read.has(list)) continue;
    read.add(list);
    tallyEmotes(tally, list, emoteAt);
    more = true;
    break;
  }
  if (!more) return;
  nukes = nukesIn(loadedPieces().all);
  const d = vod().duration;
  best = peaks(tally, 24, Math.max(60, d / 60)).filter((p) => video(p.ts) > -SLOT && video(p.ts) < d);
  drawnFor = "";
  if (picked.length) redrawStrip();
  if (!$("emote-menu").hidden) drawMenu();
}

// ---------- the marks ----------
const nukeText = (n: Nuke, at = Infinity) => `${n.mega ? "MEGA NUKE" : "NUKE"}${n.phrase ? ` ON "${n.phrase}"` : ""} · ${hitBy(n, at)} VICTIM${hitBy(n, at) === 1 ? "" : "S"}`;
const pollText = (p: PollRow) => {
  const total = p[4].reduce((a, b) => a + b, 0), top = p[4].indexOf(Math.max(...p[4]));
  return `POLL: ${p[2]} · ${p[3][top]} ${Math.round((p[4][top]! / Math.max(1, total)) * 100)}% OF ${total}`;
};

interface Mark { at: number; to: number; kind: "nuke" | "poll" | "emote"; text: string; emote?: string }
function marks(room: number): Mark[] {
  // The biggest first, as they get the room: nukes, then emotes and polls in turn.
  const size = (p: PollRow) => p[4].reduce((a, b) => a + b, 0);
  const emotes = best.slice(0, Math.max(4, Math.floor(room / 2))).map((p): Mark => ({ at: Math.max(0, video(p.ts)), to: video(p.ts) - LEAD, kind: "emote", emote: p.emote, text: `${p.emote} · ${p.n} PEOPLE IN ${SLOT} S` }));
  const votes = [...polls].sort((a, b) => size(b) - size(a)).map((p): Mark => ({ at: video(p[0]), to: video(p[0]), kind: "poll", text: pollText(p) }));
  return [
    ...[...nukes].sort((a, b) => hitBy(b, Infinity) - hitBy(a, Infinity)).map((n): Mark => ({ at: video(n.ts), to: video(n.ts) - 5, kind: "nuke", text: nukeText(n) })),
    ...Array.from({ length: Math.max(emotes.length, votes.length) }, (_, i) => [emotes[i], votes[i]]).flat().filter((m) => !!m),
  ];
}
function drawMarks() {
  const row = $("moments"), width = row.clientWidth, d = vod().duration;
  const key = `${vod().id}|${width}|${d}|${state.delay}|${nukes.length}|${nukes.reduce((a, n) => a + n.caught.length, 0)}|${best.length}|${polls.length}`;
  if (!width || key === drawnFor) return;
  drawnFor = key;
  const taken: number[] = [], out: HTMLElement[] = [], room = Math.floor(width / MARK);
  for (const m of marks(room)) {
    if (!(m.at >= 0 && m.at < d)) continue;
    const x = Math.min(width - MARK / 2, Math.max(MARK / 2, (m.at / d) * width));
    if (taken.some((t) => Math.abs(t - x) < MARK)) continue; // no room beside a bigger one
    taken.push(x);
    const b = document.createElement("button");
    b.type = "button"; b.className = `m-${m.kind}`; // not "emote": that's emotes.css's
    b.style.left = `${(x / width) * 100}%`;
    b.setAttribute("aria-label", `${shown(m.at)} · ${m.text}`);
    if (m.emote) b.append(emoteEl(m.emote)); else b.innerHTML = icon(m.kind);
    b.onclick = () => { if (state.ready) state.player!.seekTo(Math.max(0, m.to), true); };
    b.onmouseenter = b.onfocus = () => showTip(m.at, `${shown(m.at)} · ${m.text}`);
    b.onmouseleave = b.onblur = hideTip;
    out.push(b);
  }
  out.sort((a, b) => parseFloat(a.style.left) - parseFloat(b.style.left)); // Tab goes along the tape
  row.replaceChildren(...out);
  fitEmotes(row);
}
/** Emotes come in every size (emotes.css, which may still be loading): each scaled to its box. */
function fitEmotes(box: HTMLElement) {
  for (const e of box.querySelectorAll<HTMLElement>(".emote")) {
    const w = e.offsetWidth, h = e.offsetHeight, size = `${w}x${h}`;
    if (!w || !h || e.dataset.fit === size) continue;
    e.dataset.fit = size;
    e.style.scale = String(Math.min(1, (e.parentElement!.clientWidth - 2) / w, (e.parentElement!.clientHeight - 2) / h));
  }
}

// ---------- the EMOTES key ----------
/** The strip's own numbers while emotes are picked: how many people used them in the slot at s. */
export const emotesPicked = (): string[] => picked;
export const emoteUsers = (s: number): number => usersOf(tally, Math.floor(wall(s) / SLOT), picked);

function pick(list: string[]) {
  picked = list.slice(-PICKS);
  const key = $("emotes");
  key.classList.toggle("on", picked.length > 0);
  key.textContent = picked.length ? `EMOTES: ${picked.length}` : "EMOTES";
  redrawStrip();
}
function drawMenu() {
  const box = $("emote-list"), find = $<HTMLInputElement>("emote-find").value.trim().toLowerCase();
  const all = topEmotes(tally), match = find ? all.filter(([e]) => e.toLowerCase().includes(find)) : all;
  const list = [...picked.map((e) => [e, all.find(([x]) => x === e)?.[1] ?? 0] as const), ...match.filter(([e]) => !picked.includes(e)).slice(0, 30)];
  const { have, of } = loadedPieces();
  $("emote-note").textContent = !all.length ? "Chat is still loading." : !match.length ? "Nobody used an emote by that name here."
    : have < of - 1 ? "Chat is still loading; counts will grow." : `Up to ${PICKS}, counted together.`;
  const focus = (document.activeElement as HTMLElement | null)?.dataset.emote;
  box.replaceChildren(...list.map(([e, n]) => {
    const b = document.createElement("button"), pic = document.createElement("span"), name = document.createElement("span");
    b.type = "button"; b.dataset.emote = e; b.title = `${e}: used ${n} times`; b.setAttribute("aria-pressed", String(picked.includes(e)));
    pic.className = "pic"; pic.append(emoteEl(e)); pic.setAttribute("aria-hidden", "true");
    name.textContent = e;
    b.append(pic, name);
    b.onclick = (ev) => { ev.stopPropagation(); pick(picked.includes(e) ? picked.filter((x) => x !== e) : [...picked, e]); drawMenu(); };
    return b;
  }));
  if (focus) box.querySelector<HTMLElement>(`[data-emote="${CSS.escape(focus)}"]`)?.focus();
  $("emote-clear").hidden = !picked.length;
  fitEmotes(box);
}
function openMenu(open: boolean) {
  $("emote-menu").hidden = !open;
  $("emotes").setAttribute("aria-expanded", String(open));
  if (open) { $<HTMLInputElement>("emote-find").value = ""; drawMenu(); }
}

// ---------- the card over chat ----------
let cardFor = "", lastAt = 0;
/** ts: where chat is; heard: the moment of the stream being heard, whatever chat's sync is set to. */
function drawCard(ts: number, heard: number) {
  const card = $("moment-card");
  const n = nukeAt(nukes, ts), p = n ? null : pollAt(polls, ts), r = n || p ? null : ttsAt(reads, heard - TTS_LAG), what = n ?? p?.poll ?? r;
  const jumped = ts < lastAt || ts > lastAt + 5;
  lastAt = ts;
  if (!what || what === dismissed) { if (!card.hidden) { card.hidden = true; cardFor = ""; } return; }
  const off = !!n?.lifted && ts >= n.lifted.ts;
  const key = n ? `n${n.ts}|${off}|${hitBy(n, ts)}` : p ? `p${p.poll[0]}|${p.left}` : `t${r![0]}|`;
  if (key === cardFor) return;
  const fresh = !cardFor.startsWith(key.split("|")[0]! + "|");
  cardFor = key;
  card.className = n ? "nuke" : p ? "poll" : "tts";
  const line = (cls: string, text: string) => { const el = document.createElement("p"); el.className = cls; el.textContent = text; return el; };
  const body: HTMLElement[] = [];
  if (n) {
    const head = line("h", "");
    head.innerHTML = icon("nuke");
    head.append(off ? "NUKE CALLED OFF" : n.mega ? "MEGA NUKE" : "NUKE");
    const hit = hitBy(n, ts);
    body.push(head, ...(n.phrase ? [line("q", n.phrase)] : []),
      line("count", off ? `${n.lifted!.users} UNMUTED` : `${hit} VICTIM${hit === 1 ? "" : "S"}`),
      line("fine", [hit > n.victims && !off ? `${hit - n.victims} caught saying it after` : "", n.by ? `dropped by ${n.by}` : ""].filter(Boolean).join(" · ")));
  } else if (p) {
    const [, , q, options, votes, weighted, by] = p.poll, total = votes.reduce((a, b) => a + b, 0), top = Math.max(...votes), done = !p.left;
    const head = line("h", "");
    head.innerHTML = icon("poll");
    head.append(done ? "POLL · RESULT" : `POLL · ${p.left} S LEFT`);
    body.push(head, line("q", q));
    options.forEach((o, i) => {
      const pct = total ? Math.round((votes[i]! / total) * 100) : 0;
      const row = line("opt", ""), name = document.createElement("span"), num = document.createElement("span");
      name.textContent = o; num.textContent = done ? `${pct}% · ${votes[i]}` : "";
      if (done) { row.style.setProperty("--part", `${pct}%`); row.classList.toggle("top", votes[i] === top); }
      row.append(name, num);
      body.push(row);
    });
    body.push(line("fine", [done ? `${total} votes${weighted ? ", weighted by sub tier" : ""}` : "", by ? `started by ${by}` : ""].filter(Boolean).join(" · ")));
  } else {
    const [, , nick, cents, text, id, guest] = r!, head = line("h", "TTS"), who = document.createElement("span"), words = line("q", ""), a = document.createElement("a");
    who.textContent = [nick && guest ? `${nick} (not signed in)` : nick, cents ? dollars(cents) : ""].filter(Boolean).join(" · ");
    a.href = `https://www.destiny.gg/tts/${id}`; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = "OPEN ↗"; a.title = "This TTS on destiny.gg";
    a.setAttribute("aria-label", a.title);
    head.append(who, a);
    words.append(...ttsParts(text).map((p) => { const s = document.createElement("span"); s.textContent = p.text; if (p.tag) s.className = "tag"; return s; }));
    body.push(head, words);
  }
  const x = document.createElement("button");
  x.type = "button"; x.className = "x"; x.textContent = "×"; x.title = "Close"; x.setAttribute("aria-label", "Close");
  x.onclick = () => { dismissed = what; card.hidden = true; cardFor = ""; };
  card.replaceChildren(...body, x);
  card.hidden = false;
  // Watched as it drops (not jumped to): chat jolts once. style.css leaves it still for reduced motion.
  if (n && fresh && !off && !jumped && playing() && ts < n.ts + 3) {
    const lines = $("lines");
    lines.classList.remove("nuked"); void lines.offsetWidth; lines.classList.add("nuked");
  }
}

/** From tick(), for a tape with chat. */
export function momentsTick(t: number): void {
  if (Date.now() - lastLook > 400) {
    lastLook = Date.now();
    look();
    fitEmotes($("moments"));
    if (!$("emote-menu").hidden) fitEmotes($("emote-list"));
  }
  drawMarks();
  drawCard(wall(t), wallAt(vod(), 0, t));
}

/** The tape went (the miniplayer's close). */
export function momentsGone(): void { $("moment-card").hidden = true; $("moments").textContent = ""; cardFor = drawnFor = ""; }

export function initMoments(): void {
  const key = $("emotes"), menu = $("emote-menu"), find = $<HTMLInputElement>("emote-find");
  key.onclick = (e) => { e.stopPropagation(); if (state.vod) openMenu(menu.hidden); };
  find.oninput = drawMenu;
  find.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $("emote-list").querySelector<HTMLElement>('button[aria-pressed="false"]')?.click(); } };
  $("emote-clear").onclick = (e) => { e.stopPropagation(); pick([]); drawMenu(); };
  document.addEventListener("click", (e) => { if (!menu.hidden && !(e.target as Element).closest("#emote-menu")) openMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { openMenu(false); key.focus(); } });
  $("lines").addEventListener("animationend", (e) => { if (e.target === $("lines")) $("lines").classList.remove("nuked"); });
}
