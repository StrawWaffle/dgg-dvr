// Chapters on the player: the list beside chat, skipping kinds of chapter, snapping strip
// clicks to chapter starts, and the end card.
import { roomLeads, roomShown, roomSplit } from "./room";
import { KINDS, chapterBody, kindColor, kindOf, labelKind } from "../lib/kinds";
import { cleanTitle, fmt } from "../lib/time";
import { sheetRowUrl, watchUrl } from "../lib/links";
import { $, store, stored, storedText, unstore } from "../ui/dom";
import { icon } from "../ui/display";
import { now, playing, shown, state, vod } from "./state";
import { osd } from "./deck";
import { pinned } from "./chat";
import { runSearch } from "./search";
import { showSpeedKey } from "./qol";
import { open } from "./main";
import { loadEdits, videoRows } from "./edits";

export const chapterAt = (t: number) => {
  let i = -1;
  (state.vod ? state.vod.chapters : []).forEach(([c], j) => { if (c <= t + 0.5) i = j; });
  return i;
};
const chapterKind = (i: number) => kindOf(vod().chapters[i]![1]);
const chapterText = (i: number) => chapterBody(vod().chapters[i]![1]);
const kindName = (i: number) => KINDS[chapterKind(i)]![0];

// ---------- the side panel: chat, chapters, what was said (readalong.ts), or a search ----------
type Side = "chat" | "chapters" | "said" | "search" | "room";
export let side: Side = "chat";
/** Whether the tape has a transcript (readalong.ts finds out after it opens). */
let hasSaid = false;
export function setHasSaid(has: boolean): void { hasSaid = has; $("ptab-said").hidden = !has; if (!has && !$("read-panel").hidden) showSide(side); }
/** The tab showing beside the video. */
export const sideShown = (): Side => side;
export function showSide(which: Side): void {
  side = which;
  if (which !== "room") store("dvr:side", which); // the next visit opens on chat, not on a room
  const hasCh = !!(state.vod && state.vod.chapters.length);
  if ((which === "chapters" && !hasCh) || (which === "said" && !hasSaid)) which = "chat";
  $("side-tabs").hidden = false;
  $("ptab-chapters").hidden = !hasCh;
  $("ptab-said").hidden = !hasSaid;
  for (const [tab, panel] of [["room", "room-panel"], ["chat", "lines"], ["chapters", "chap-list"], ["said", "read-panel"], ["search", "search-panel"]] as const) {
    $(`ptab-${tab}`).setAttribute("aria-selected", String(which === tab));
    $(panel).hidden = which !== tab;
  }
  const both = which === "room" && roomSplit(); // the replayed chat over the room's
  if (both) $("lines").hidden = false;
  $("chat").classList.toggle("split", both);
  $("resume").hidden = !(which === "chat" || both) || pinned;
  roomShown(which === "room");
  listNow = -2; // scroll the playing chapter into view
  if (which === "search") { $("chat-search").focus(); runSearch(); }
}

function fillChapterList(quiet = false) {
  const list = $("chap-list");
  list.textContent = "";
  (state.vod ? state.vod.chapters : []).forEach(([t, label, row], i) => {
    const k = kindOf(label);
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button"; b.dataset.i = String(i);
    b.innerHTML = `<span class="t"></span><i style="background:${kindColor(k)}"></i><span class="body"><span class="k"></span><span class="x"></span></span>`;
    b.querySelector(".t")!.textContent = shown(t);
    b.querySelector(".k")!.textContent = k >= 0 ? KINDS[k]![0].toUpperCase() : labelKind(label).toUpperCase();
    b.querySelector(".x")!.textContent = chapterBody(label);
    li.append(b);
    const sheet = row && sheetRowUrl(row);
    if (sheet) {
      // Beside the button, not in it, so a click opens the sheet without seeking.
      const a = document.createElement("a");
      a.className = "row"; a.href = sheet; a.target = "_blank"; a.rel = "noopener";
      a.textContent = "SHEET"; a.title = "Open this chapter's row in the Last Week on Destiny sheet (new tab)";
      li.append(a);
    }
    list.append(li);
  });
  if (state.vod?.draftChapters && state.vod.chapters.length) { // last, so the list's children still match the chapters
    const li = document.createElement("li");
    li.className = "draft";
    li.textContent = "From the Last Week on Destiny sheet as its editors write it: chapters show up a few minutes late and may still change.";
    list.append(li);
  }
  const tape = state.vod;
  void loadEdits().then(() => { if (state.vod === tape) { list.querySelectorAll(".vid, .vids-h").forEach((x) => x.remove()); list.append(...videoRows()); } });
  saveRules();
  if (!quiet) { showSide(side); return; }
  // Only the CHAPTERS tab: the panel showing stays as it is (a search isn't run again).
  const has = !!(state.vod && state.vod.chapters.length);
  $("ptab-chapters").hidden = !has;
  if (!has && !list.hidden) showSide("chat");
}
let listNow = -2;
function syncChapterList(i: number) {
  if (i === listNow) return;
  const list = $("chap-list");
  list.querySelectorAll("li.now").forEach((li) => li.classList.remove("now"));
  const li = list.children[i];
  if (li) {
    li.classList.add("now");
    if (!list.hidden) li.scrollIntoView({ block: listNow === -2 ? "center" : "nearest" });
  }
  listNow = i;
}

// ---------- what to do with each kind of chapter: play, play fast, or skip ----------
// The viewer's own choice per kind, in this browser. A FAST chapter plays at the fast speed and
// the viewer's own speed comes back after it. Playback that runs into a SKIP chapter jumps to the
// next one it doesn't skip. Both say so, with a way back. A chapter picked by hand plays normally.
type Rule = "play" | "fast" | "skip";
const PRESETS: [string, Record<string, Rule>][] = [["PLAY ALL", {}], ["FAST AFK", { AFK: "fast" }], ["SKIP AFK", { AFK: "skip" }],
  ["FAST AFK + CHATTING", { AFK: "fast", Chatting: "fast" }]];
const RULES: [Rule, string][] = [["play", "PLAY"], ["fast", "FAST"], ["skip", "SKIP"]];
let rules: Record<string, Rule> = {};
let fastRate = 2;
const ruleOf = (i: number): Rule => { const k = chapterKind(i); return (k >= 0 && rules[KINDS[k]![0]]) || "play"; };
export const isSkipped = (i: number) => ruleOf(i) === "skip";
export const isFast = (i: number) => ruleOf(i) === "fast";
let allowed = -1, lastI: number | null = null, lastT: number | null = null;
let userRate = 1, ourRate: number | null = null, fastI = -1; // speeds: the viewer's own, the one a FAST chapter set

function saveRules() {
  store("dvr:chapters", rules);
  store("dvr:fast", String(fastRate));
  unstore("dvr:skip");
  const set = Object.entries(rules).filter(([, r]) => r !== "play");
  const fast = set.filter(([, r]) => r === "fast").map(([k]) => k), skip = set.filter(([, r]) => r === "skip").map(([k]) => k);
  const b = $("skip");
  b.querySelector(".lbl")!.textContent = !set.length ? "PLAY ALL"
    : set.length <= 2 ? [fast.length && `FAST ${fast.join(" + ")}`, skip.length && `SKIP ${skip.join(" + ")}`].filter(Boolean).join(" · ").toUpperCase()
    : [fast.length && `${fast.length} FAST`, skip.length && `${skip.length} SKIP`].filter(Boolean).join(" · ");
  b.classList.toggle("on", set.length > 0);
  const menu = $("skip-menu");
  menu.querySelectorAll<HTMLElement>("button[data-rule]").forEach((x) => x.setAttribute("aria-pressed", String((rules[x.dataset.kind!] || "play") === x.dataset.rule)));
  menu.querySelectorAll<HTMLElement>("button[data-preset]").forEach((p) => {
    const want = PRESETS[+p.dataset.preset!]![1];
    p.setAttribute("aria-pressed", String(KINDS.every(([k]) => (want[k] || "play") === (rules[k] || "play"))));
  });
  menu.querySelectorAll<HTMLElement>("button[data-rate]").forEach((x) => x.setAttribute("aria-pressed", String(+x.dataset.rate! === fastRate)));
  const n = state.vod ? state.vod.chapters.length : 0; // the draft note after a live stream's chapters isn't one
  [...$("chap-list").children].forEach((li, i) => { if (i < n) { li.classList.toggle("skip", isSkipped(i)); li.classList.toggle("fast", isFast(i)); } });
  if (fastI >= 0) { fastI = -1; checkFast(); }
}
function fillRates() {
  const box = $("skip-menu").querySelector(".rates")!;
  const fast = rates().filter((r) => r > 1);
  box.querySelectorAll("button").forEach((x) => x.remove());
  if (!fast.includes(fastRate)) fastRate = fast[fast.length - 1] || 2;
  for (const r of fast) {
    const x = document.createElement("button");
    x.type = "button"; x.dataset.rate = String(r); x.textContent = `${r}×`;
    x.onclick = () => { fastRate = r; saveRules(); };
    box.append(x);
  }
  saveRules();
}

// ---------- playback speed ----------
// The embed offers what getAvailablePlaybackRates says (0.25 to 2 today). YouTube's own keys
// (Shift+. and Shift+,) only reach the player while it has focus, so the page handles them too.
export const rates = (): number[] => {
  try { const r = state.player!.getAvailablePlaybackRates(); if (r && r.length) return r; } catch { /* not ready */ }
  return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
};
export function stepRate(dir: number): void {
  if (!state.ready) return;
  const list = rates(), r = state.player!.getPlaybackRate();
  const next = dir > 0 ? list.find((x) => x > r) : [...list].reverse().find((x) => x < r);
  if (next) state.player!.setPlaybackRate(next);
  else osd(`SPEED ${r}× · ${dir > 0 ? "FASTEST" : "SLOWEST"}`);
}
/** From the player's onPlaybackRateChange: ours (a FAST chapter), or the viewer's (keys or YouTube's menu). */
export function rateChanged(r: number): void {
  if (ourRate !== null && r === ourRate) { showRate(); return; }
  userRate = r; ourRate = null;
  if (fastI >= 0) { allowed = fastI; fastI = -1; } // they chose a speed in a FAST chapter: keep theirs
  osd(`SPEED ${r}×`);
  showRate();
}
/** A speed the room asks for (room.ts), not the viewer's choice. */
export function rateFor(r: number): void { ourRate = r; state.player!.setPlaybackRate(r); }
function showRate() {
  const r = state.ready ? state.player!.getPlaybackRate() : 1;
  $("rate-read").textContent = fastI >= 0 ? `FAST ${r}×` : r !== 1 ? `SPEED ${r}×` : "";
  showSpeedKey(r, fastI >= 0);
}
function endFast() {
  fastI = -1; ourRate = null;
  if (state.ready && state.player!.getPlaybackRate() !== userRate) state.player!.setPlaybackRate(userRate);
  showRate();
}
function checkFast() {
  if (roomLeads()) return;
  const i = chapterAt(now());
  const fast = i >= 0 && i !== allowed && isFast(i) && fastRate > userRate;
  if (fast && fastI !== i) {
    const kind = kindName(i).toUpperCase();
    if (fastI < 0) {
      osd(`${kind} AT ${fastRate}×`);
      toast(`Playing ${kind} at ${fastRate}×: ${chapterText(i)}`, ["NORMAL SPEED", () => { allowed = i; endFast(); }]);
    }
    fastI = i; ourRate = fastRate;
    if (state.player!.getPlaybackRate() !== fastRate) state.player!.setPlaybackRate(fastRate);
    showRate();
  } else if (!fast && fastI >= 0) endFast();
}

/** Called from tick() with the playing time. */
export function chapterTick(t: number): void {
  const ch = vod().chapters;
  if (!ch.length) { if (fastI >= 0) endFast(); return; }
  const i = chapterAt(t);
  syncChapterList(i);
  // Only when playback itself ran into the chapter: not after a seek, and not when opened there.
  const ranInto = playing() && lastI !== null && lastT !== null && i !== lastI && t - lastT >= 0 && t - lastT < 2.5 * Math.max(1, fastRate);
  if (i !== lastI && i !== allowed) allowed = -1;
  lastI = i; lastT = t;
  checkFast();
  if (roomLeads()) return; // the room says where the video goes
  if (!ranInto || i < 0 || i === allowed || !isSkipped(i)) return;
  let j = i;
  while (j < ch.length && isSkipped(j)) j++;
  const kinds = [...new Set(ch.slice(i, j).map((_, n) => kindName(i + n)))].join(", ").toUpperCase();
  if (j >= ch.length) {
    toast(`The rest of this stream is ${kinds}, which you skip. Playing it anyway.`, null);
    allowed = i;
    return;
  }
  const what = j - i === 1 ? `${kinds}: ${chapterText(i)}` : `${j - i} CHAPTERS (${kinds})`;
  lastI = j; lastT = ch[j]![0];
  state.player!.seekTo(ch[j]![0], true);
  osd(`SKIPPED ${kinds}`);
  toast(`Skipped ${what} · ${fmt(ch[j]![0] - ch[i]![0])}`, ["WATCH IT", () => { allowed = i; lastI = i; lastT = ch[i]![0]; state.player!.seekTo(ch[i]![0], true); }]);
}

// ---------- toast: a short note over the bottom of the player ----------
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, action: [string, () => void] | null, ms = 8000): void {
  const el = $("toast");
  el.textContent = "";
  const s = document.createElement("span"); s.textContent = text; el.append(s);
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = action[0];
    b.onclick = () => { action[1](); el.hidden = true; };
    el.append(b);
  }
  const x = document.createElement("button");
  x.type = "button"; x.className = "x"; x.textContent = "×"; x.title = "Close"; x.onclick = () => (el.hidden = true);
  el.append(x);
  el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.hidden = true), ms);
}

// ---------- the strip: clicks near a chapter mark land on its start ----------
export function snapTime(s: number): number {
  const ch = vod().chapters;
  if (!ch.length) return s;
  const near = 6 / $("heat").clientWidth * vod().duration; // 6 px either side
  let best: number | null = null;
  for (const [c] of ch) if (Math.abs(c - s) <= near && (best === null || Math.abs(c - s) < Math.abs(best - s))) best = c;
  return best === null ? s : best;
}

// ---------- the end card: recent streams instead of YouTube's end screen ----------
export function onPlayerState(s: number): void {
  if (s === 0) showEndCard(); else if (s === 1 || s === 3) $("endcard").hidden = true;
}
function showEndCard() {
  const card = $("endcard"), vods = state.vods, at = vods.findIndex((v) => v.id === vod().id);
  const next = at > 0 ? vods[at - 1]! : null; // the list is newest first
  const recent = vods.filter((v) => v.id !== vod().id && v !== next).slice(0, next ? 5 : 6);
  const tile = (v: (typeof vods)[number], big: boolean) => {
    const a = document.createElement("a");
    a.className = "card" + (big ? " next" : "");
    a.href = watchUrl(v.id);
    a.innerHTML = `<span class="th"><img alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg"><span class="len"></span></span><span class="meta"></span><span class="ti"></span>`;
    a.querySelector(".len")!.textContent = fmt(v.duration);
    a.querySelector(".meta")!.textContent = (big ? "UP NEXT · " : "") + v.date;
    a.querySelector(".ti")!.textContent = cleanTitle(v.title);
    a.onclick = (e) => { e.preventDefault(); card.hidden = true; open(v.id, 0, null); };
    return a;
  };
  card.textContent = "";
  const head = document.createElement("div");
  head.className = "head";
  head.innerHTML = `<span>END OF TAPE</span><span class="keys"><button type="button" class="again">REPLAY</button><button type="button" class="x" title="Close">×</button></span>`;
  head.querySelector<HTMLElement>(".again")!.onclick = () => { card.hidden = true; state.player!.seekTo(0, true); state.player!.playVideo(); };
  head.querySelector<HTMLElement>(".x")!.onclick = () => (card.hidden = true);
  const grid = document.createElement("div");
  grid.className = "cards";
  if (next) grid.append(tile(next, true));
  recent.forEach((v) => grid.append(tile(v, false)));
  const more = document.createElement("a");
  more.className = "more"; more.href = "./"; more.textContent = "ALL STREAMS →";
  card.append(head, grid, more);
  card.hidden = false;
}

/** The tape's chapters changed as it plays (a live stream's, from the sheet: live.ts). The panel
 * that's showing stays; the CHAPTERS tab and the chapter keys appear with the first ones. */
export function chaptersChanged(): void {
  $("ch-prev").hidden = $("ch-next").hidden = !vod().chapters.length;
  lastI = null; lastT = null; listNow = -2; // a chapter that moved isn't playback running into it
  fillChapterList(true);
}

/** Called from open() for each new tape. */
export function chaptersOpened(): void {
  $("endcard").hidden = true; $("toast").hidden = true;
  allowed = -1; lastI = null; lastT = null; listNow = -2; fastI = -1; ourRate = null;
  fillChapterList();
}

export function initChapters(): void {
  const saved = storedText("dvr:side", "chat");
  side = saved === "chapters" || saved === "said" || saved === "search" ? saved : "chat";
  rules = stored<Record<string, Rule> | null>("dvr:chapters", null)
    ?? Object.fromEntries(stored<string[]>("dvr:skip", []).map((k) => [k, "skip" as Rule])); // the first version's list
  fastRate = stored<number>("dvr:fast", 2) || 2;

  $("ptab-chat").onclick = () => showSide("chat");
  $("ptab-chapters").onclick = () => showSide("chapters");
  $("ptab-search").onclick = () => showSide("search");
  $("chap-list").addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button[data-i]");
    if (!b || !state.ready) return;
    const i = +b.dataset.i!;
    allowed = i; // chosen on purpose: play it even if its kind is skipped
    state.player!.seekTo(vod().chapters[i]![0], true);
  });

  const menu = $("skip-menu");
  menu.innerHTML = `<p class="h">WHILE PLAYING</p><div class="presets"></div><div class="rules"></div>`
    + `<div class="rates"><span>FAST SPEED</span></div>`
    + `<p class="note">FAST plays those chapters sped up, then your own speed comes back. SKIP jumps past them. Either way a note says what happened, with a button to undo it. A chapter you pick yourself always plays normally. Saved in this browser.</p>`;
  PRESETS.forEach(([name, want], i) => {
    const p = document.createElement("button");
    p.type = "button"; p.dataset.preset = String(i); p.textContent = name;
    p.onclick = () => { rules = { ...want }; saveRules(); };
    menu.querySelector(".presets")!.append(p);
  });
  for (const [name, color] of KINDS) {
    const row = document.createElement("div");
    row.className = "rule";
    row.innerHTML = `<i style="background:${color}"></i><span class="n"></span><span class="seg3"></span>`;
    row.querySelector(".n")!.textContent = name.toUpperCase();
    for (const [rule, label] of RULES) {
      const x = document.createElement("button");
      x.type = "button"; x.dataset.kind = name; x.dataset.rule = rule; x.textContent = label;
      x.onclick = () => { if (rule === "play") delete rules[name]; else rules[name] = rule; saveRules(); };
      row.querySelector(".seg3")!.append(x);
    }
    menu.querySelector(".rules")!.append(row);
  }
  const key = $("skip");
  key.insertAdjacentHTML("afterbegin", icon("next"));
  key.onclick = (e) => {
    e.stopPropagation(); menu.hidden = !menu.hidden; key.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) fillRates();
  };
  document.addEventListener("click", (e) => { if (!menu.hidden && !(e.target as Element).closest("#skip-menu")) { menu.hidden = true; key.setAttribute("aria-expanded", "false"); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { menu.hidden = true; key.focus(); } });
  saveRules();
}
