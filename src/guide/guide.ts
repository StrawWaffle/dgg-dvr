// The guide: every stream's Last Week on Destiny breakdown laid out on one page.
// Boring mode (the default): every stream as a thumbnail, newest first.
// Clock view: one row per day in the viewer's time zone, 00:00 to 24:00, with what chat
// watched in between (mitchdev.net). Stream view: one row per stream, from its start.
import { fromRow, type TapeRow } from "../lib/tapes";
import { thumbHashToDataURL } from "thumbhash";
import { $, pageZoom, store, stored } from "../ui/dom";
import { themeSwitch } from "../ui/theme";
import { go } from "../ui/nav";
import { pasteBox } from "../ui/paste";
import { browserZone, zoneName, zoneOptions, zoneParts, zoneTime } from "../lib/zones";
import { KINDS, chapterBody, kindOf } from "../lib/kinds";
import { cleanTitle, hm, hmsLong as hms, linkTime, pad2 as pad } from "../lib/time";
import { clockUrl, kickId, kickWatchUrl, watchUrl } from "../lib/links";
import type { EmbedRecord, KickRecord, VodRecord } from "../lib/types";
import { NOW_URL, embedTarget, fetchNow, liveRec, whileVisible, type LiveNow, type LiveRec, type TopEmbed } from "../lib/now";
import { saidSearch } from "../lib/access";
import { SHOWS, chapterIs, destinyShowAt, kickShow, showById, showTitle, youtubeShow, type Show } from "../lib/shows";
import { joinedTime, streamEnd, streamTime } from "../lib/sync";
import { filmFrom, filmUrl, findFilms, ratingUrl, type Film, type FilmKind, type FilmRow } from "../lib/films";

const DAY = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTH = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];

// ---------- types ----------
/** A stretch of a stream [a, e) in seconds of video, with its kind and text. */
interface Seg { a: number; e: number; kind: number; text: string; low?: string }
interface StreamBlock extends Seg { emb?: false; x: number; w: number; v: VodRecord; at: number; abs?: number }
/** A Kick recording of an embedded channel, while Kick keeps it. */
interface Rec { channel: string; start: number; end: number; expires: number; src: string; title: string; thumb?: string | undefined }
interface EmbedBlock {
  emb: true; platform: string; text: string; x: number; w: number; abs: number; end: number; rank: number; rec: Rec | null; low?: string; href?: string; live?: boolean;
  top?: TopEmbed; ext?: boolean; // chat's embed now (/now.json), up to the now-line; ext: it plays on destiny.gg's bigscreen
  show?: Show; // a community show (../lib/shows.ts): named and drawn whichever embed rank is picked
}
type Block = StreamBlock | EmbedBlock;
/** What keys and RANDOM need of a row or tile. */
interface RowRef { vods: VodRecord[]; url?: string; d0?: number; d1?: number }
interface Row extends RowRef {
  month: number; y: number; m: number; label: string; weekend: boolean; sub?: string; span: number;
  blocks: Block[]; marks: number[]; now?: number | null; any?: boolean; live?: boolean;
}
interface Position { t: number; at?: number }
interface KickRecent { src: string; start: number | null; title: string; exp: number | null; at: number }
type View = "list" | "clock" | "stream";
interface State {
  vods: VodRecord[]; embeds: EmbedRecord[]; kick: KickRecord[]; positions: Record<string, Position>;
  view: View; channel: string; embedRank: number; tz: string; collapsed: Record<string, boolean>;
  /** A community show picked in the legend (the timeline views): only it, as a kind would be. */
  show: string | null;
  /** MOVIES: what the search box asks for, and films, TV or both. */
  filmFind: string; filmKind: FilmKind;
  embedSort: "new" | "watched"; kind: number | null; rows: RowRef[]; sel: number; cur: number; embHits: number;
}
interface Prefs { view?: string; embedRank?: number; embeds?: boolean; tz?: string; collapsed?: Record<string, boolean>; embedSort?: string }

// ---------- state ----------
// The address carries the view (?view=clock), the embed rank (&embeds=2, or off) and the search
// (&q=), so a link opens the same page; ?at=<unix> (from the player) picks that moment's day.
const VIEWS: View[] = ["list", "clock", "stream"];
const EMBEDS = "embeds"; // the channel menu's last but one: what chat had up between his streams
const MOVIES = "movies"; // and its last: chat's movie nights (../lib/films.ts)
const CHANNELS = [...SHOWS.filter((s) => s.list).map((s) => s.id), EMBEDS, MOVIES]; // boring mode's channel menu (shows.json)
let guide: HTMLElement, tip: HTMLElement, params: URLSearchParams, state: State;
let touch: MediaQueryList; // touch screens have no hover
let dismissed: Record<string, number> = {};
let active = true; // false while the player is the view: the overview is hidden, its listeners rest
let loaded: Promise<void> = Promise.resolve();
const blockOf = new WeakMap<Element, Block>();

const isView = (v: unknown): v is View => VIEWS.includes(v as View);
function initState() {
  params = new URLSearchParams(location.search);
  const prefs = stored<Prefs>("dvr:guide", {});
  const rankParam = ({ off: -1, 1: 0, 2: 1, 3: 2 } as Record<string, number>)[params.get("embeds") ?? ""];
  const view = params.get("view");
  state = {
    vods: [], embeds: [], kick: [], positions: {},
    view: isView(view) ? view : isView(prefs.view) ? prefs.view : "list",
    // Boring mode lists Destiny's streams ("") and nothing else, or one of CHANNELS' Kick recordings (while Kick keeps them).
    channel: CHANNELS.includes(params.get("channel") ?? "") ? params.get("channel")! : "",
    // Which embed the 24 h view shows between streams: -1 none, 0 the most watched, 1 the 2nd, 2 the 3rd.
    embedRank: rankParam ?? ([-1, 0, 1, 2].includes(prefs.embedRank as number) ? prefs.embedRank! : prefs.embeds === false ? -1 : 0),
    tz: prefs.tz || "", // "" = the browser's own zone
    filmFind: params.get("find") ?? "", filmKind: "",
    collapsed: prefs.collapsed || {}, // shelves above the months that the viewer folded away
    embedSort: prefs.embedSort === "new" ? "new" : "watched", // top embeds: longest watched, or newest first
    kind: null, show: SHOWS.some((s) => s.colors && s.id === params.get("show")) ? params.get("show") : null,
    rows: [], sel: -1, cur: -1, embHits: 0, // cur: the picked block in the selected row (←→)
  };
}
const savePrefs = () => store("dvr:guide", { view: state.view, embedRank: state.embedRank, tz: state.tz, collapsed: state.collapsed, embedSort: state.embedSort });
function syncUrl() {
  const u = new URL(location.href);
  u.searchParams.set("view", state.view);
  if (state.view === "clock" && state.embedRank !== 0) u.searchParams.set("embeds", state.embedRank < 0 ? "off" : String(state.embedRank + 1));
  else u.searchParams.delete("embeds");
  if (state.view === "list" && state.channel) u.searchParams.set("channel", state.channel); else u.searchParams.delete("channel");
  if (state.view !== "list" && state.show) u.searchParams.set("show", state.show); else u.searchParams.delete("show");
  if (onMovies() && state.filmFind.trim()) u.searchParams.set("find", state.filmFind.trim()); else u.searchParams.delete("find");
  u.searchParams.delete("at");
  history.replaceState(null, "", u);
}

const clock = (u: number) => { const p = zoneParts(u, state.tz); return `${pad(p.h)}:${pad(p.mi)}`; };
const dayLabel = (p: { dow: number; m: number; d: number }) => `${DAY[p.dow]} ${pad(p.m)}/${pad(p.d)}`;
const shortDate = (u: number) => { const p = zoneParts(u, state.tz); return `${p.d} ${MONTH[p.m - 1]!.slice(0, 3)}`; };

// A stream as segments [start, end) in seconds of video, each with its kind and text.
// Worked out once per stream: with every year listed that is 30,000+ segments.
let segsOf = new WeakMap<VodRecord, Seg[]>(); // made anew when the chapters arrive (withChapters)
function segments(v: VodRecord): Seg[] {
  let segs = segsOf.get(v);
  if (segs) return segs;
  if (!v.chapters.length) segs = [{ a: 0, e: v.duration, kind: -1, text: cleanTitle(v.title) }];
  else segs = v.chapters.map(([t, label], i) => ({
    a: t, e: i + 1 < v.chapters.length ? v.chapters[i + 1]![0] : v.duration,
    kind: kindOf(label), text: label, low: label.toLowerCase(),
  })).filter((s) => s.e > s.a);
  segsOf.set(v, segs);
  return segs;
}

function matches(s: Seg, v: VodRecord): boolean {
  if (showPicked()) return chapterIs(showPicked()!, s.text); // a show picked: Destiny's chapters that are it
  return state.kind === null || s.kind === state.kind;
}
/** The show picked in the legend, in the timeline views only (boring mode has the channel buttons). */
const showPicked = (): Show | null => (state.view !== "list" && state.show ? showById(state.show) : null);
/** A kind or a show picked: the rest dimmed. */
const picking = () => state.kind !== null || !!showPicked();

// ---------- rows ----------
function streamRows(): { rows: Row[]; span: number; ticks: [number, string][] } {
  const lv = liveSpan();
  const span = Math.max(12, Math.ceil(Math.max(lv ? lv.e - lv.a : 0, ...state.vods.map((v) => v.duration)) / 7200) * 2) * 3600;
  const rows: Row[] = [];
  if (lv) {
    const p = zoneParts(lv.a, state.tz);
    const row: Row = {
      month: p.y * 12 + p.m - 1, y: p.y, m: p.m, label: lv.live ? "LIVE NOW" : "JUST ENDED", weekend: false, live: true,
      sub: `${hm(lv.e - lv.a)} ${lv.title}`, span, vods: [], marks: [], blocks: [liveBlock(lv, lv.a, lv.e, 0, lv.e - lv.a)],
    };
    if (lv.href) row.url = lv.href;
    rows.push(row);
  }
  for (const v of state.vods) {
    const p = zoneParts(v.start, state.tz);
    rows.push({
      month: p.y * 12 + p.m - 1, y: p.y, m: p.m, label: dayLabel(p), weekend: p.dow === 0 || p.dow === 6,
      sub: `${hm(v.duration)} ${cleanTitle(v.title)}`, span, vods: [v],
      blocks: segments(v).map((s): StreamBlock => ({ ...s, x: s.a, w: s.e - s.a, v, at: s.a })),
      marks: state.positions[v.id] ? [state.positions[v.id]!.t] : [],
    });
  }
  return { rows, span, ticks: Array.from({ length: span / 7200 + 1 }, (_, i): [number, string] => [i * 7200, `${i * 2}h`]) };
}

function clockRows(): { rows: Row[]; span: number; ticks: [number, string][] } {
  const span = 86400, rows: Row[] = [];
  if (!state.vods.length) return { rows, span, ticks: [] };
  const newest = Math.max(Date.now() / 1000, ...state.vods.map(streamEnd));
  const oldest = Math.min(...state.vods.map((v) => v.start));
  // Days in the chosen zone, newest first; each runs from its local midnight to the next (23 or 25 h across DST).
  const top = zoneParts(newest, state.tz), bottom = zoneParts(oldest, state.tz);
  const firstDay = Date.UTC(bottom.y, bottom.m - 1, bottom.d);
  const streams = state.vods.map((v) => [v.start, streamEnd(v), v] as const); // newest start first
  const longest = Math.max(...state.vods.map((v) => v.duration));
  let from = 0; // first stream that started before this day ends (days go newest first too)
  const embeds = state.embedRank < 0 ? [] : state.embeds.filter((r) => (r[4] || 0) === state.embedRank).sort((a, b) => b[0] - a[0]);
  const longestEmbed = Math.max(0, ...embeds.map(([a, e]) => e - a));
  let embedFrom = 0;
  const pending = kickOnly(), lv = liveSpan(), lt = liveTop();
  const shows = state.embedRank < 0 && !showPicked() ? [] : showSpans(); // a show picked is drawn with embeds off too
  let next1: number | null = null; // the next day's midnight, from the step before
  for (let day = Date.UTC(top.y, top.m - 1, top.d); day >= firstDay; day -= 86400000) {
    const cal = new Date(day), y = cal.getUTCFullYear(), m = cal.getUTCMonth() + 1, dd = cal.getUTCDate();
    // Usually exactly a day before the next midnight; ask the slow way only across a DST change.
    let d0: number | null = next1 === null ? null : next1 - 86400;
    if (d0 === null || (({ h, mi }) => h || mi)(zoneParts(d0, state.tz))) d0 = zoneTime(y, m, dd, 0, 0, 0, state.tz);
    let d1: number;
    if (next1 === null) { const next = new Date(day + 86400000); d1 = zoneTime(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, 0, state.tz); } else d1 = next1;
    const blocks: Block[] = [], vods: VodRecord[] = [], marks: number[] = [], cover: [number, number][] = [];
    while (from < streams.length && streams[from]![0] >= d1) from++;
    for (let j = from; j < streams.length && streams[j]![0] > d0 - longest; j++) {
      const [s0, s1, v] = streams[j]!;
      if (s1 <= d0) continue;
      vods.push(v); cover.push([s0, s1]);
      for (const s of segments(v)) {
        // Where Kick saved the stream in pieces, the time missing between them is left empty: a
        // chapter across a join is drawn in two.
        const cuts = [s.a, ...(v.joins ?? []).map(([t]) => t).filter((t) => t > s.a && t < s.e), s.e];
        for (let c = 0; c + 1 < cuts.length; c++) {
          const g = streamTime(v.joins, cuts[c]!) - cuts[c]!;
          const a = Math.max(s0 + cuts[c]! + g, d0), e = Math.min(s0 + cuts[c + 1]! + g, d1);
          if (e > a) blocks.push({ ...s, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, v, at: joinedTime(v.joins, a - s0), abs: a });
        }
      }
      const p = state.positions[v.id], pw = p && s0 + streamTime(v.joins, p.t);
      if (pw && pw >= d0 && pw < d1) marks.push((pw - d0) / (d1 - d0) * span);
    }
    for (const rec of pending) {
      const a = Math.max(rec.start, d0), e = Math.min(rec.end, d1);
      if (e <= a) continue;
      cover.push([rec.start, rec.end]);
      blocks.push({ emb: true, platform: "kick", text: "Destiny", x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, abs: a, end: e, rank: -1, rec });
    }
    if (lv) { // his live time is his: no "between streams" embeds over it
      const a = Math.max(lv.a, d0), e = Math.min(lv.e, d1);
      if (e > a) { cover.push([lv.a, lv.e]); blocks.push(liveBlock(lv, a, e, (a - d0) / (d1 - d0) * span, (e - a) / (d1 - d0) * span)); }
    }
    // Community shows, whichever rank is picked, where no stream of Destiny's covers them; chat's
    // embed of the picked rank keeps to the rest.
    const showCover: [number, number][] = [];
    for (const sp of shows) {
      if (sp.e <= d0 || sp.a >= d1) continue;
      for (const [a, e] of uncovered(sp.a, sp.e, d0, d1, cover)) {
        showCover.push([a, e]);
        blocks.push({ emb: true, platform: sp.platform, text: sp.show.name, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, abs: a, end: e,
          rank: state.embedRank, rec: sp.rec, show: sp.show });
      }
    }
    if (embeds.length) {
      while (embedFrom < embeds.length && embeds[embedFrom]![0] >= d1) embedFrom++;
      for (let j = embedFrom; j < embeds.length && embeds[j]![0] > d0 - longestEmbed; j++) {
        const [a0, e0, platform, name] = embeds[j]!;
        if (e0 <= d0) continue;
        // Only the parts no stream or show covers.
        for (const [a, e] of uncovered(a0, e0, d0, d1, showCover.length ? [...cover, ...showCover] : cover)) blocks.push({ emb: true, platform, text: name, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, abs: a, end: e, rank: state.embedRank,
          rec: platform === "kick" ? kickRecording(name, a, e) : null });
      }
    }
    const dow = cal.getUTCDay();
    const now = Date.now() / 1000;
    if (lt && now >= d0 && now < d1) liveTopBlock(blocks, cover, lt, d0, d1, span, now);
    rows.push({
      month: y * 12 + m - 1, y, m, label: dayLabel({ dow, m, d: dd }), d0, d1,
      weekend: dow === 0 || dow === 6, span, vods, blocks, marks,
      now: now >= d0 && now < d1 ? (now - d0) / (d1 - d0) * span : null,
    });
    next1 = d0;
  }
  return { rows, span, ticks: Array.from({ length: 9 }, (_, i): [number, string] => [i * 10800, `${pad(i * 3 % 24)}:00`]) };
}

/** The parts of [a0, e0) within the day [d0, d1) that nothing in `cover` covers, 5 minutes or longer. */
function uncovered(a0: number, e0: number, d0: number, d1: number, cover: [number, number][]): [number, number][] {
  let pieces: [number, number][] = [[Math.max(a0, d0), Math.min(e0, d1)]];
  for (const [c0, c1] of cover) pieces = pieces.flatMap(([a, e]): [number, number][] => [[a, Math.min(e, c0)], [Math.max(a, c1), e]]).filter(([a, e]) => e - a >= 300);
  return pieces;
}

// Community shows on the 24 h clock (../lib/shows.ts), newest first: their Kick recordings while Kick
// keeps them (The Blue Wave only by its titles), and chat's embeds of them at any rank (YouTube ones like
// The Lesser Evil; a Kick show's older ones, once Kick has deleted the recording).
interface ShowSpan { a: number; e: number; show: Show; platform: string; rec: Rec | null }
function showSpans(): ShowSpan[] {
  const now = Date.now() / 1000, out: ShowSpan[] = [];
  for (const [channel, start, end, expires, src, title, thumb] of state.kick) {
    const show = kickShow(channel, title);
    if (show && expires > now) out.push({ a: start, e: end, show, platform: "kick", rec: { channel, start, end, expires, src, title, thumb } });
  }
  const recs = out.slice();
  const byShow = new Map<string, ShowSpan>(); // the last embed span per show, to join chat's 15-minute pieces
  for (const [a, e, platform, name] of [...state.embeds].sort((x, y) => x[0] - y[0])) {
    const show = platform === "youtube" ? youtubeShow(name) : platform === "kick" ? SHOWS.find((s) => s.kick === name.toLowerCase() && !s.title) ?? null : null;
    if (!show || recs.some((r) => r.show === show && r.a < e && r.e > a)) continue;
    const last = byShow.get(show.id);
    if (last && a <= last.e + 60) { last.e = Math.max(last.e, e); continue; }
    const sp: ShowSpan = { a, e, show, platform, rec: null };
    byShow.set(show.id, sp); out.push(sp);
  }
  return out.sort((x, y) => y.a - x.a);
}

// Chat's embed of the rank the 24 h view shows, while it's up and Destiny isn't live (/now.json).
function liveTop(): TopEmbed | null {
  if (state.embedRank < 0 || liveNow.live) return null;
  return liveNow.top?.find((e) => e.rank === state.embedRank) ?? null;
}
const sameEmbed = (b: EmbedBlock, e: TopEmbed) => b.platform === e.platform && [e.id.toLowerCase(), e.title.toLowerCase()].includes(b.text.toLowerCase());
const topStart = (e: TopEmbed, at: number) => Math.max(0, at - (e.kick?.start ?? at));
/** The embed chat has up now, drawn up to the now-line and clickable: that rank's last block from
 * data/embeds.json carried on to now when it's the same embed (the list runs an hour or two behind),
 * otherwise a new block from at most 15 minutes back. */
function liveTopBlock(blocks: Block[], cover: [number, number][], e: TopEmbed, d0: number, d1: number, span: number, now: number) {
  const mine = blocks.filter((b): b is EmbedBlock => !!b.emb && b.rank === state.embedRank && b.abs < now);
  let b = mine.reduce<EmbedBlock | null>((m, x) => (!m || x.end > m.end ? x : m), null);
  if (!b || !sameEmbed(b, e) || now - b.end > 3 * 3600) {
    let a = Math.max(d0, now - 900, b ? Math.min(b.end, now) : d0);
    for (const [c0, c1] of cover) if (c1 > a && c0 < now) a = Math.max(a, Math.min(c1, now));
    if (now - a < 60) return;
    b = { emb: true, platform: e.platform, text: e.platform === "youtube" ? e.title : e.id, x: (a - d0) / (d1 - d0) * span, w: 0, abs: a, end: now, rank: state.embedRank, rec: null };
    blocks.push(b);
  }
  const t = embedTarget(e, topStart(e, b.abs));
  b.end = now; b.w = (now - b.abs) / (d1 - d0) * span; b.rec = null; b.top = e; b.live = true; b.href = t.href; b.ext = t.external;
}

// The Kick recording of an embedded channel that was live during [a, e), while Kick still has it
// (data/kick-vods.json: [channel, start, end, expires, playlist, title, thumbnail], from the updater).
function kickRecording(name: string, a: number, e: number): Rec | null {
  const ch = name.toLowerCase(), now = Date.now() / 1000;
  let best: KickRecord | null = null, most = 0;
  for (const r of state.kick) {
    if (r[0] !== ch || r[3] <= now) continue;
    const overlap = Math.min(e, r[2]) - Math.max(a, r[1]);
    if (overlap > most) { most = overlap; best = r; }
  }
  return best && { channel: best[0], start: best[1], end: best[2], expires: best[3], src: best[4], title: best[5], thumb: best[6] };
}
// Plays the recording at the moment `at` (unix), with destiny.gg chat from then.
function kickUrl(rec: Rec, name: string, at: number): string {
  return kickWatchUrl({ src: rec.src, start: rec.start, title: `${name}: ${rec.title}`, exp: rec.expires }, Math.max(0, Math.min(at, rec.end - 5) - rec.start));
}

// Destiny's streams that Kick has and OmniBased hasn't uploaded yet (the updater lists Kick's copy
// minutes after a stream ends; the upload follows an hour or more later). Each plays Kick's copy.
function kickOnly(): Rec[] {
  const now = Date.now() / 1000;
  return state.kick.filter((r) => r[0] === "destiny" && r[3] > now
    && !state.vods.some((v) => Math.min(streamEnd(v), r[2]) - Math.max(v.start, r[1]) > (r[2] - r[1]) / 2))
    .map(([channel, start, end, expires, src, title, thumb]): Rec => ({ channel, start, end, expires, src, title, thumb }));
}

// ---------- live ----------
// Destiny's stream while it's live (data/live-now.json, from the updater's watcher), drawn up to now
// and growing, so his live time isn't left empty or filled with "between streams" embeds. After it
// ends it stays as "just ended" (Kick's copy) until data/kick-vods.json lists that copy (kickOnly)
// or OmniBased's upload covers it. rank -2 marks it among the embed blocks.
let liveNow: LiveNow = { live: false };
const LIVE_MAX = 24 * 3600; // older than this the file is stale (the watcher stopped), not a stream
const JUST_ENDED = 6 * 3600; // how long an ended stream waits for Kick's copy to be listed
interface LiveSpan { a: number; e: number; live: boolean; title: string; href?: string }
/** The player at the moment `u` (unix) of his stream, with destiny.gg chat: Kick's recording as it's
 * written, or YouTube's live stream until Kick's turns up (a few minutes in). Neither yet: null, and
 * the block and badge aren't links. Ended: Kick's copy, an ordinary recording. */
function liveUrl(u: number): string | null {
  const d = liveNow;
  if (d.kick_src) {
    const s = d.kick_start || d.start!;
    return kickWatchUrl({ src: d.kick_src, start: s, title: `Destiny: ${(d.title || "").trim() || "live"}`, ...(d.live ? { live: true, channel: "destiny" } : {}) }, Math.max(0, u - s));
  }
  if (d.youtube && d.live) {
    const s = d.youtube_start || d.start!, q = new URLSearchParams({ v: d.youtube, start: String(s), live: "1", ch: "destiny" });
    if (u - s > 1) q.set("t", linkTime(u - s));
    return "watch.html?" + q;
  }
  return null;
}
function liveSpan(): LiveSpan | null {
  const d = liveNow, now = Date.now() / 1000, a = d.start || d.kick_start;
  if (!a || now - a > LIVE_MAX || a > now) return null;
  const title = (d.title || "").trim() || "Destiny";
  if (d.live) { const href = liveUrl(a); return href ? { a, e: now, live: true, title, href } : { a, e: now, live: true, title }; }
  if (!d.ended || now - d.ended > JUST_ENDED || d.ended <= a) return null;
  const listed = (s: number, e: number) => Math.min(e, d.ended!) - Math.max(s, a) > (d.ended! - a) / 2;
  if (state.vods.some((v) => listed(v.start, streamEnd(v))) || kickOnly().some((r) => listed(r.start, r.end))) return null;
  const href = liveUrl(a);
  return href ? { a, e: d.ended, live: false, title, href } : { a, e: d.ended, live: false, title };
}
const liveText = (l: LiveSpan) => `${l.live ? "LIVE" : "JUST ENDED"} · ${l.title}`;
function liveBlock(l: LiveSpan, a: number, e: number, x: number, w: number): EmbedBlock {
  const b: EmbedBlock = { emb: true, platform: "live", text: liveText(l), x, w, abs: a, end: e, rank: -2, rec: null, live: l.live };
  const href = l.href && liveUrl(a); // from where this day's part starts; a click picks the moment
  if (href) b.href = href;
  return b;
}
/** The live blocks drawn now, to grow each minute without drawing everything again. */
let liveEls: { el: HTMLElement; b: EmbedBlock; d0: number; d1: number; span: number }[] = [];
function liveBadge() {
  let el = document.getElementById("live-badge") as HTMLAnchorElement | null;
  const l = liveSpan();
  if (!el) {
    el = document.createElement("a");
    el.id = "live-badge"; el.className = "live-badge";
    el.title = "Destiny is live: watch from the start with destiny.gg chat (click the timeline's LIVE block for any moment since)";
    $("lives").append(el);
  }
  const on = !!l && l.live;
  el.hidden = !on;
  // A community show live on Kick (the watcher follows their channels whether or not chat has them up;
  // The Blue Wave only while imreallyimportant's title says so): its own button each, green.
  // A show also on Destiny's own stream now (his title names it) is under his LIVE already.
  const lives = liveShows().filter(({ show }) => !(on && show.chapter && show.title && showTitle(show, liveNow.title)));
  let prev: HTMLElement = el;
  for (const s of SHOWS.filter((x) => x.badge)) {
    const id = `show-badge-${s.id}`;
    let b = document.getElementById(id) as HTMLAnchorElement | null;
    if (!b) {
      b = document.createElement("a");
      b.id = id; b.className = "live-badge other";
      prev.after(b);
    }
    prev = b;
    const rec = lives.find((x) => x.show === s)?.rec;
    b.hidden = !rec;
    // More than one at once: the short names (LIVE, AE, BW), so they fit the bar.
    const short = (on ? 1 : 0) + lives.length > 1;
    b.textContent = short ? s.short : s.name.toUpperCase();
    if (short) b.setAttribute("aria-label", `${s.short}: ${s.name}, live on Kick`); else b.removeAttribute("aria-label");
    if (rec) {
      b.href = kickWatchUrl({ src: rec.src, start: rec.start ?? null, title: `${s.name}: ${(rec.title || "").trim() || "live"}`, live: true, channel: rec.channel });
      b.title = `${s.name} is live on Kick${rec.channel !== s.id ? ` (${rec.channel})` : ""}${rec.title ? `: ${rec.title.trim()}` : ""}. Watch from the start with destiny.gg chat`;
    }
  }
  $("lives").hidden = !on && !lives.length;
  if (on) {
    el.textContent = on && lives.length ? "LIVE" : `LIVE ${hm(Date.now() / 1000 - l!.a)}`;
    const href = liveUrl(l!.a); // from the start
    if (href) el.href = href; else el.removeAttribute("href");
  }
}
/** The community shows live on Kick now, as the watcher lists them (../lib/shows.ts). */
function liveShows(): { show: Show; rec: LiveRec }[] {
  const out: { show: Show; rec: LiveRec }[] = [];
  for (const s of SHOWS) {
    const rec = s.kick ? liveRec(liveNow, s.kick) : null;
    if (rec && showTitle(s, rec.title)) out.push({ show: s, rec });
  }
  return out;
}
// What, changed, draws the overview again; counts and titles alone are updated in place.
const liveKey = () => JSON.stringify([liveNow.live, liveNow.start, liveNow.ended, liveNow.kick_src, liveNow.youtube, liveNow.title,
  (liveNow.embeds || []).map((e) => e.src), (liveNow.top || []).map((e) => [e.platform, e.id, e.kick?.src])]);
async function fetchLive(): Promise<void> {
  const d = await fetchNow();
  if (d) liveNow = d; // neither answered (offline): keep what we had
}
/** Every minute: the live block and badge grow; a change (live, ended, new day) draws again. */
async function liveTick() {
  const before = liveKey();
  await fetchLive();
  if (!active || searching) { if (liveKey() !== before) unseen = true; return; }
  const now = Date.now() / 1000;
  const newDay = state.view === "clock" && state.rows.length && state.rows[0]!.d1! <= now;
  if (liveKey() !== before || newDay) { redraw(); return; }
  liveBadge();
  if (state.view === "list") { liveRow(); liveTileTick(); }
  for (const { el, b, d0, d1, span } of liveEls) {
    if (!b.live) continue;
    if (b.top) b.top = liveNow.top?.find((e) => e.platform === b.top!.platform && e.id === b.top!.id) ?? b.top; // its count
    b.end = Math.min(now, d1);
    if (b.rank === -2) b.text = liveText(liveSpan() ?? { a: b.abs, e: now, live: true, title: liveNow.title || "Destiny" });
    b.w = Math.min(span - b.x, (b.end - b.abs) / (d1 - d0) * span);
    el.style.width = (b.w / span * 100) + "%";
  }
  for (const k of guide.querySelectorAll<HTMLElement>(".row .who .t.live-t")) { const l = liveSpan(); if (l) k.textContent = `${hm(l.e - l.a)} ${l.title}`; }
}
/** Draw again, kept where it was scrolled to. */
function redraw() {
  const y = scrollY;
  render();
  while (draw.done < draw.n && document.documentElement.scrollHeight < y + innerHeight * 2) fill(draw.done + 24);
  scrollTo(0, y);
}

const embMatches = (b: EmbedBlock): boolean => !!showPicked() && b.show?.id === state.show; // a kind picked: embeds have none

// ---------- drawing ----------
const PLATFORM: Record<string, string> = { kick: "K", youtube: "YT", twitch: "TTV", rumble: "R", angelthump: "AT", facebook: "FB", vimeo: "V" };
function renderGuide(): number {
  const { rows, span, ticks } = state.view === "clock" ? clockRows() : streamRows();
  state.rows = rows; state.cur = -1; state.embHits = 0;
  $("ticks").innerHTML = ticks.map(([t, l]) => `<span style="left:${t / span * 100}%">${l}</span>`).join("");
  guide.style.setProperty("--tick", `calc(100% / ${ticks.length - 1})`);
  const filtering = picking();
  let shown = 0, rowsHit = 0;
  for (const r of rows) {
    const streamHit = r.blocks.some((b) => !b.emb && matches(b, b.v)), embHits = r.blocks.filter((b) => b.emb && embMatches(b)).length;
    r.any = streamHit || embHits > 0;
    if (r.any) rowsHit++;
    state.embHits += embHits;
    if (streamHit || (!filtering && r.vods.length)) shown += r.vods.length;
  }
  if (showPicked()) shown = rowsHit; // the days (or streams) it's on
  let month: number | null = null;
  liveEls = [];
  startDrawing(rows.length, (i, out) => {
    const r = rows[i]!;
    if (r.month !== month) {
      month = r.month;
      out.append(monthHead(r.m, r.y));
    }
    const row = document.createElement("div");
    row.className = "row"; row.dataset.i = String(i);
    const who = document.createElement("div");
    who.className = "who";
    const d = document.createElement("span");
    d.className = "d" + (r.weekend ? " wk" : ""); d.textContent = r.label;
    who.append(d);
    if (r.live) d.classList.add("live-d");
    if (r.sub) { const t = document.createElement("span"); t.className = "t" + (r.live ? " live-t" : ""); t.textContent = r.sub; who.append(t); }
    const track = document.createElement("div");
    track.className = "track";
    for (const b of r.blocks) {
      const el = document.createElement(b.emb && !b.rec && !b.href ? "span" : "a");
      el.className = "blk" + (b.emb ? (b.rank === -2 ? " emb live" + (b.live ? " on" : " own")
        : " emb" + (b.top ? (b.ext ? " ext" : " play") + " now" : b.rec ? " play" : "") + (b.rank < 0 ? " own" : "") + (b.show ? " show" : "")) : b.kind < 0 ? " plain" : "");
      el.style.left = (b.x / span * 100) + "%";
      el.style.width = (b.w / span * 100) + "%";
      if (b.emb) {
        el.dataset.p = PLATFORM[b.platform] || b.platform;
        if (b.rec) (el as HTMLAnchorElement).href = kickUrl(b.rec, b.text, b.abs);
        else if (b.href) (el as HTMLAnchorElement).href = b.href;
        if (b.ext) { (el as HTMLAnchorElement).target = "_blank"; (el as HTMLAnchorElement).rel = "noopener"; }
        if (b.top) liveEls.push({ el, b, d0: r.d0 ?? b.abs, d1: r.d1 ?? b.abs + span, span });
        if (b.rank === -2) { el.dataset.p = b.live ? "●" : "K"; liveEls.push({ el, b, d0: r.d0 ?? b.abs, d1: r.d1 ?? b.abs + span, span }); }
        if (filtering && !embMatches(b)) el.classList.add("dim");
        if (b.show?.colors) { el.style.setProperty("--c1", b.show.colors[0]); el.style.setProperty("--c2", b.show.colors[1]); }
      } else {
        el.style.background = b.kind >= 0 ? KINDS[b.kind]![1] : "";
        const sh = SHOWS.find((s) => s.colors && chapterIs(s, b.text));
        if (sh) { el.classList.add("show-ch"); el.style.setProperty("--c1", sh.colors![0]); }
        (el as HTMLAnchorElement).href = watchUrl(b.v.id, b.at);
        if (!matches(b, b.v)) el.classList.add("dim");
      }
      if (b.w / span * zoomNow() > 0.045) el.append(chapterBody(b.text));
      else if (b.emb && b.rank === -2) el.setAttribute("aria-label", b.text);
      else if (b.emb && b.top) el.setAttribute("aria-label", `${b.text}, live now${b.ext ? " on destiny.gg's bigscreen" : ""}`);
      else if (b.emb && b.show) { el.setAttribute("aria-label", `${b.text}${b.rec ? ", Kick's recording" : ""}`); if (el.tagName === "SPAN") el.setAttribute("role", "img"); } // a label needs a role on a span
      else if (!b.emb || b.rec) el.setAttribute("aria-label", b.emb ? `${b.text}'s Kick recording` : `${b.kind >= 0 ? KINDS[b.kind]![0] + ": " : ""}${chapterBody(b.text)}`); // too narrow for its text
      blockOf.set(el, b);
      track.append(el);
    }
    for (const m of r.marks) { const k = document.createElement("span"); k.className = "mark"; k.style.left = (m / span * 100) + "%"; track.append(k); }
    if (r.now !== null && r.now !== undefined) { const k = document.createElement("span"); k.className = "nowline"; k.style.left = (r.now / span * 100) + "%"; track.append(k); }
    if (filtering && !r.any) row.classList.add("off");
    if (i === state.sel) row.classList.add("sel");
    row.append(who, track);
    out.append(row);
  }, rows.length ? null : "No streams yet.", (i) => rows[i]!.y, (i) => !!rows[i]!.any, (i) => {
    const b = rows[i]!.blocks.find((b) => (b.emb ? !!b.rec && filtering && embMatches(b) : !filtering || matches(b, b.v)));
    return !b ? null : b.emb ? kickUrl(b.rec!, b.text, b.abs) : watchUrl(b.v.id, filtering ? b.at : 0);
  });
  if (zoomNow() > 1) requestAnimationFrame(zoomFocus);
  return shown;
}

// ---------- zoom (phones, the timelines) ----------
// 2× or 4×: the rows are wider than the screen and scroll sideways together, the dates and the
// ruler kept in step (guide.css). A fresh zoom, or a fresh drawing at 0, starts at the first
// stream on screen rather than at the left edge.
const ZOOMS = [1, 2, 4];
const phone = matchMedia("(max-width: 700px)");
let zoom = 1;
const zoomNow = () => (phone.matches && state.view !== "list" ? zoom : 1);
function zoomFocus() {
  if (guide.scrollLeft > 0) return;
  const top = $("ruler").getBoundingClientRect().bottom;
  const row = [...guide.querySelectorAll<HTMLElement>(".row")].find((r) => r.getBoundingClientRect().bottom > top);
  const blk = row?.querySelector<HTMLElement>(".blk:not(.emb)") ?? row?.querySelector<HTMLElement>(".blk");
  const who = row?.querySelector<HTMLElement>(".who");
  if (blk && who) guide.scrollLeft = Math.max(0, blk.getBoundingClientRect().left - who.getBoundingClientRect().right - 12);
}
function setZoom(z: number) {
  const view = $("guide-view"), mid = (guide.scrollLeft + guide.clientWidth / 2) / Math.max(1, guide.scrollWidth), was = zoom;
  zoom = ZOOMS.includes(z) ? z : 1;
  view.style.setProperty("--zoom", String(zoom));
  view.classList.toggle("zoomed", zoom > 1);
  $("gzoom").textContent = `${zoom}×`;
  if (state.view === "list" || !guide.childElementCount) return;
  const sel = state.sel;
  render(); state.sel = sel;
  if (was > 1 && zoom > 1) requestAnimationFrame(() => { guide.scrollLeft = mid * guide.scrollWidth - guide.clientWidth / 2; });
}

// Boring mode: a grid of thumbnails by month, the newest streams first under LATEST, then what the
// viewer left halfway. Only Destiny's: chat's embeds have a channel of their own (renderEmbeds). The
// legend narrows it to the streams with a matching segment, and each tile then opens at that segment.
type ListItem = { v: VodRecord; hit: Seg | null; start: number } | { v?: undefined; url: string; start: number; el: () => HTMLAnchorElement };
function renderList(): number {
  if (state.channel === EMBEDS) return renderEmbeds();
  if (state.channel === MOVIES) return renderFilms();
  if (state.channel) return renderChannel(state.channel);
  const filtering = state.kind !== null;
  const items: ListItem[] = filtering ? [] : notUploaded();
  for (const v of state.vods) {
    const hit = filtering ? segments(v).find((s) => matches(s, v)) ?? null : null;
    if (!filtering || hit) items.push({ v, hit, start: v.start });
  }
  state.rows = items.map((x) => (x.v ? { vods: [x.v] } : { vods: [], url: x.url }));
  const latest = filtering ? 0 : latestCount();
  let month: number | null = null, grid: HTMLDivElement | null = null;
  startDrawing(items.length, (i, out) => {
    const x = items[i]!, p = zoneParts(x.start, state.tz);
    const key = i < latest ? -1 : p.y * 12 + p.m;
    if (key !== month || !grid) {
      month = key;
      grid = document.createElement("div"); grid.className = "tiles";
      const h = monthHead(p.m, p.y);
      if (i < latest) { h.textContent = "LATEST"; grid.id = "latest"; }
      out.append(h, grid);
    }
    if (x.v) { grid.append(tile(x.v, x.hit, i)); return; }
    const t = x.el();
    t.dataset.i = String(i);
    if (i === state.sel) t.classList.add("sel");
    grid.append(t);
  }, items.length ? null : filtering ? "No streams match." : "No streams yet.", (i) => zoneParts(items[i]!.start, state.tz).y, () => true,
  (i) => { const x = items[i]!; return x.v ? watchUrl(x.v.id, x.hit ? x.hit.a : 0) : x.url; });
  if (!filtering) continueRow();
  tileWidth();
  return items.length;
}

// LATEST is one full row of the grid, two where a row holds only a few (phones).
function latestCount(): number {
  const probe = document.createElement("div");
  probe.className = "tiles";
  guide.append(probe);
  const cols = getComputedStyle(probe).gridTemplateColumns.split(" ").length;
  probe.remove();
  return cols < 4 ? Math.max(4, cols * 2) : cols;
}

// Destiny's newest streams before OmniBased's upload is in, newest first: the one on now (or just
// ended, until Kick lists its copy), then Kick's copies newer than the newest upload. Older ones
// without an upload stay in the 24 h view at their time.
function notUploaded(): ListItem[] {
  const out: ListItem[] = [], l = liveSpan();
  if (l && (l.live || l.href)) {
    const pic = liveNow.kick_start ? `${NOW_BASE}/kick/destiny.jpg` : liveNow.youtube ? `https://i.ytimg.com/vi/${encodeURIComponent(liveNow.youtube)}/mqdefault_live.jpg` : undefined;
    const url = l.href ?? "https://www.destiny.gg/bigscreen";
    out.push({ url, start: l.a, el: () => {
      const t = kickTile({ href: url, external: !l.href, name: "DESTINY", title: l.title, when: l.a, thumb: l.live ? pic : undefined,
        badge: l.live ? "LIVE" : "KICK", live: l.live, note: liveNote(l) });
      if (l.live) t.id = "live-tile";
      return t;
    } });
  }
  const newest = Math.max(0, ...state.vods.map((v) => v.start));
  for (const rec of kickOnly().filter((r) => r.start > newest).sort((a, b) => b.start - a.start)) {
    const pos = state.positions[kickId(rec.src)], url = kickUrl(rec, "Destiny", rec.start + (pos ? pos.t : 0));
    out.push({ url, start: rec.start, el: () => {
      const t = kickTile({ href: url, name: `DESTINY · ${hm(rec.end - rec.start)}`, title: rec.title,
        when: rec.start, exp: rec.expires, prog: pos ? pos.t / (rec.end - rec.start) * 100 : 0, thumb: rec.thumb });
      t.title = "Kick's copy, until the YouTube upload is in";
      return t;
    } });
  }
  return out;
}
const liveNote = (l: LiveSpan) => (l.live ? `Live since ${clock(l.a)} · ${hm(l.e - l.a)}` : `Just ended · ${hm(l.e - l.a)}`);
/** Each minute: how long he's been live, on his tile. (Anything else that changes draws again.) */
function liveTileTick() {
  const m = document.querySelector("#live-tile .meta .m"), l = liveSpan();
  if (m && l) m.textContent = liveNote(l);
}

// The shelves' tiles take the width of the month grid's (which stretches to fill its columns).
function tileWidth() {
  const t = guide.querySelector(".tiles:not(.continue) > .tile");
  if (t) guide.style.setProperty("--tile-w", t.getBoundingClientRect().width / pageZoom() + "px");
}

// Each thumbnail starts as a blurred likeness of itself (data/thumbs.json, ThumbHashes made at build
// by scripts/thumbs.mjs) and the picture fades in over it once loaded (style.css, img.in).
let thumbs: Record<string, string> = {};
const likeness = new Map<string, string>();
function placeholder(th: Element, key: string | null) {
  const hash = key && thumbs[key];
  if (!hash) return;
  let url = likeness.get(hash);
  if (!url) {
    url = thumbHashToDataURL(Uint8Array.from(atob(hash), (c) => c.charCodeAt(0)));
    likeness.set(hash, url);
  }
  (th as HTMLElement).style.backgroundImage = `url(${url})`;
}
const kickKey = (url: string) => { try { return new URL(url).pathname; } catch { return null; } }; // as scripts/thumbs.mjs
/** The site's small copy of a Kick thumbnail (made at build with its hash), or Kick's own. */
function kickPicture(url: string) {
  const key = kickKey(url), m = key && thumbs[key] ? /\/videos\/([0-9a-f-]{36})\//.exec(key) : null;
  return m ? `data/kick-thumbs/${m[1]}.webp` : url;
}

// The strip under a stream's picture: its segments in their kinds' colours. Drawn grey until the
// chapters arrive, then coloured in place (withChapters).
const stripOf = (segs: Seg[], v: VodRecord) =>
  segs.map((s) => `<i style="width:${(s.e - s.a) / v.duration * 100}%;background:${s.kind >= 0 ? KINDS[s.kind]![1] : "#2a3330"}"></i>`).join("");
const stripVod = new WeakMap<Element, VodRecord>();

// The first pictures of a drawing are the ones on screen: asked for at once, not when laid out, and
// shown as they arrive (style.css fades in only the lazy ones, which needs the load event).
let eager = 0;
const firstPics = () => (eager++ < 8 ? `loading="eager"${eager <= 3 ? ' fetchpriority="high"' : ""}` : 'loading="lazy"');

// "~": the start is only the rough one from chat's !live replies, so chat may need syncing.
const ROUGH = "Rough start time: chat may need syncing (FIND in the player)";
function tile(v: VodRecord, hit: Seg | null, i?: number): HTMLAnchorElement {
    const segs = segments(v), p = zoneParts(v.start, state.tz);
    const pos = state.positions[v.id];
    const a = document.createElement("a");
    a.className = "tile" + (i !== undefined && i === state.sel ? " sel" : "");
    if (i !== undefined) a.dataset.i = String(i);
    a.href = watchUrl(v.id, hit ? hit.a : pos ? pos.t : 0);
    const prog = pos ? `<span class="prog" style="width:${Math.min(100, pos.t / v.duration * 100)}%"></span>` : "";
    a.innerHTML = `<div class="th"><img ${firstPics()} alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg">`
      + `<span class="len">${hm(v.duration)}</span>${prog}<div class="strip">${stripOf(segs, v)}</div></div>`
      + `<div class="meta"><span class="d${p.dow === 0 || p.dow === 6 ? " wk" : ""}">${dayLabel(p)}</span> <span class="m">${clock(v.start)}</span>${v.source === "live" ? ` <span class="rough" title="${ROUGH}">~</span>` : ""}</div>`
      + `<div class="ti"></div>`;
    a.querySelector(".ti")!.textContent = cleanTitle(v.title);
    placeholder(a.firstElementChild!, v.id);
    stripVod.set(a.querySelector(".strip")!, v);
    if (hit) {
      const h = document.createElement("div");
      h.className = "hit"; h.textContent = `${hms(hit.a)} ${chapterBody(hit.text)}`;
      a.append(h);
    }
    return a;
}

// A Kick recording as a tile: Kick's thumbnail with the channel's name on it, or without one the
// name in its place.
// Live tiles say what's on instead of a date (`note`), name their platform in the
// corner (`badge`, red while `live` is Destiny's own) and open bigscreen in a new tab (`external`).
interface KickTileInfo {
  href: string; name: string; title: string; when: number; exp?: number | null; prog?: number; watched?: number; thumb?: string | undefined;
  badge?: string; note?: string; live?: boolean; external?: boolean;
}
function kickTile({ href, name, title, when, exp, prog, watched, thumb, badge, note, live, external }: KickTileInfo): HTMLAnchorElement {
  const a = document.createElement("a"), p = zoneParts(when, state.tz);
  a.className = "tile"; a.href = href;
  if (external) { a.target = "_blank"; a.rel = "noopener"; }
  a.innerHTML = `<div class="th kth${thumb ? " pic" : ""}">${thumb ? `<img ${firstPics()} alt="">` : ""}<span class="kname"></span><span class="len${live ? " on" : ""}"></span>${prog ? `<span class="prog" style="width:${Math.min(100, prog)}%"></span>` : ""}</div>`
    + (note !== undefined ? `<div class="meta"><span class="m"></span></div>`
      : `<div class="meta"><span class="d${p.dow === 0 || p.dow === 6 ? " wk" : ""}">${dayLabel(p)}</span> <span class="m">${clock(when)}${watched ? ` · chat watched ${hm(watched)}` : ""}${exp ? ` · Kick keeps it until ${shortDate(exp)}` : ""}</span></div>`)
    + `<div class="ti"></div>`;
  a.querySelector(".len")!.textContent = badge ?? "KICK";
  if (note !== undefined) a.querySelector(".meta .m")!.textContent = note;
  a.querySelector(".kname")!.textContent = name;
  a.querySelector(".ti")!.textContent = title;
  if (thumb) {
    const img = a.querySelector("img")!, th = a.querySelector(".th")!;
    const small = kickPicture(thumb);
    let own = small !== thumb;
    img.src = small; img.onerror = () => {
      if (own) { own = false; img.src = thumb; return; } // the small copy isn't there after all: Kick's own
      img.remove(); th.classList.remove("pic"); (th as HTMLElement).style.backgroundImage = "";
    };
    placeholder(th, kickKey(thumb));
  }
  return a;
}

// A row of tiles that scrolls sideways (‹ › or a trackpad), with a heading that folds it away
// (remembered), after the element given or on top. Its tiles are as wide as the month grid's.
function shelf(key: string, title: string, tiles: HTMLElement[], extra: HTMLElement | null, after: Element | null = null) {
  const h = document.createElement("div"), b = document.createElement("button"), row = document.createElement("div");
  const nav = document.createElement("span");
  nav.className = "nav";
  for (const [d, label] of [[-1, "‹"], [1, "›"]] as const) {
    const n = document.createElement("button");
    n.type = "button"; n.textContent = label; n.dataset.d = String(d);
    n.setAttribute("aria-label", d < 0 ? "Scroll back" : "Scroll on");
    n.onclick = () => row.scrollBy({ left: d * row.clientWidth * 0.9, behavior: "smooth" });
    nav.append(n);
  }
  const ends = () => {
    const back = nav.children[0] as HTMLButtonElement, on = nav.children[1] as HTMLButtonElement;
    back.disabled = row.scrollLeft <= 2;
    on.disabled = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
    nav.hidden = back.disabled && on.disabled;
  };
  row.addEventListener("scroll", ends, { passive: true });
  new ResizeObserver(ends).observe(row);
  h.className = "month shelf"; row.className = "tiles continue";
  b.type = "button"; b.setAttribute("aria-controls", (row.id = `shelf-${key}`));
  const show = () => {
    const folded = !!state.collapsed[key];
    b.textContent = `${folded ? "▸" : "▾"} ${title}${folded ? ` (${row.children.length})` : ""}`;
    b.setAttribute("aria-expanded", String(!folded)); b.title = folded ? "Show" : "Hide";
    row.hidden = folded;
  };
  b.onclick = () => { state.collapsed[key] = !state.collapsed[key]; savePrefs(); show(); };
  row.append(...tiles); h.append(b, nav); show();
  if (extra) nav.before(extra);
  if (after) after.after(h, row); else guide.prepend(h, row);
  return { h, row, show, ends };
}

// Continue watching: streams started in this browser (the positions the player saves) and not
// near their end, most recently watched first, one row of them under LATEST. Kick
// recordings opened in the player (dvr:kick-recent) count too, while Kick keeps them.
// × hides one until it's watched again; the place in it and its progress bar stay.
function continueRow() {
  const vods = new Map(state.vods.map((v) => [v.id, v]));
  const recent = stored<Record<string, KickRecent>>("dvr:kick-recent", {});
  const now = Date.now() / 1000;
  const items: { id: string; at: number; label: string; el: () => HTMLElement }[] = [];
  for (const [id, p] of Object.entries(state.positions)) {
    if ((dismissed[id] || 0) >= (p.at || 0) || !(p.t > 60)) continue;
    const v = vods.get(id), r = recent[id];
    if (v && p.t < v.duration - 300) items.push({ id, at: p.at || 0, label: cleanTitle(v.title), el: () => tile(v, null) });
    else if (!v && r && r.src && (!r.exp || r.exp > now)) {
      const rec = state.kick.find((k) => k[4] === r.src), len = rec ? rec[2] - rec[1] : 0;
      if (len && p.t > len - 300) continue;
      const [name = "", ...rest] = (r.title || "Kick VOD").split(": ");
      const u = new URLSearchParams({ kick: r.src, title: r.title || "" });
      if (r.start) u.set("start", String(r.start));
      if (r.exp) u.set("exp", String(r.exp));
      u.set("t", linkTime(p.t));
      items.push({ id, at: p.at || 0, label: r.title || "Kick VOD", el: () => kickTile({ href: "watch.html?" + u, name: rest.length ? name : "Kick", title: rest.length ? rest.join(": ") : name,
        when: (r.start || 0) + p.t, exp: r.exp, prog: len ? p.t / len * 100 : 0, thumb: rec?.[6] }) });
    }
  }
  items.sort((a, b) => b.at - a.at).splice(30);
  if (!items.length) return;
  const tiles = items.map(({ id, label, el }) => {
    const wrap = document.createElement("div");
    wrap.className = "cw";
    const x = document.createElement("button");
    x.type = "button"; x.className = "dismiss"; x.textContent = "×";
    x.title = "Remove from continue watching"; x.setAttribute("aria-label", `Remove ${label} from continue watching`);
    x.onclick = () => {
      dismissed[id] = Date.now();
      store("dvr:dismissed", dismissed);
      wrap.remove();
      if (!s.row.children.length) { s.h.remove(); s.row.remove(); }
      s.show();
    };
    wrap.append(el(), x);
    return wrap;
  });
  const clear = document.createElement("button");
  clear.type = "button"; clear.className = "clear"; clear.textContent = "CLEAR ALL";
  clear.title = "Remove everything from continue watching (places in them are kept)";
  clear.onclick = () => {
    for (const { id } of items) dismissed[id] = Date.now();
    store("dvr:dismissed", dismissed);
    s.h.remove(); s.row.remove();
  };
  const s = shelf("continue", "CONTINUE WATCHING", tiles, clear, guide.querySelector("#latest"));
}

// LIVE NOW, on top of the embeds: what chat has up now (/now.json), then the community shows live on
// Kick that chat hasn't up. Destiny himself is under his own channel (notUploaded). Each minute
// (liveTick) the tiles' counts change in place; a different set of tiles is drawn again, the page
// kept where it was.
let liveShelf: { h: HTMLElement; row: HTMLElement; key: string } | null = null;
const NOW_BASE = new URL(NOW_URL).origin;
interface LiveTile { key: string; info: KickTileInfo }
function liveTiles(): LiveTile[] {
  const out: LiveTile[] = [], now = Date.now() / 1000;
  for (const e of liveNow.top || []) {
    const t = embedTarget(e);
    out.push({ key: `${e.platform}/${e.id}`, info: { href: t.href, external: t.external, name: e.platform === "youtube" ? "YOUTUBE" : e.id, title: e.title, when: now,
      thumb: e.picture, badge: e.platform === "youtube" ? "YT" : e.where.toUpperCase(), note: `${e.count} in chat watching${t.external ? " · on bigscreen" : ""}` } });
  }
  for (const { show, rec } of liveShows()) {
    const key = `kick/${rec.channel}`;
    if (out.some((x) => x.key.toLowerCase() === key)) continue;
    out.push({ key, info: { href: kickWatchUrl({ src: rec.src, start: rec.start ?? null, title: `${show.name}: ${(rec.title || "").trim() || "live"}`, live: true, channel: rec.channel }),
      name: show.name, title: rec.title || "", when: now, thumb: `${NOW_BASE}/kick/${rec.channel}.jpg`, badge: "KICK", note: rec.channel === show.id ? "Live on Kick" : `Live on Kick · ${rec.channel}` } });
  }
  return out;
}
function liveRow() {
  if (state.view !== "list" || state.channel !== EMBEDS) return;
  const tiles = liveTiles(), key = tiles.map((t) => t.key).join("|");
  const old = liveShelf && liveShelf.h.isConnected ? liveShelf : null;
  if (old && old.key === key) { // the same tiles: new counts and links
    [...old.row.children].forEach((a, i) => {
      const t = tiles[i]!.info;
      (a as HTMLAnchorElement).href = t.href;
      a.querySelector(".meta .m")!.textContent = t.note!;
      a.querySelector(".ti")!.textContent = t.title;
    });
    return;
  }
  const keep = !!old && scrollY > 0; // measured only then: reading the height lays the page out
  const h0 = keep ? document.documentElement.scrollHeight : 0;
  if (old) { old.h.remove(); old.row.remove(); }
  liveShelf = null;
  if (tiles.length) {
    const s = shelf("live", "LIVE NOW", tiles.map((t) => kickTile(t.info)), null);
    s.h.classList.add("live-shelf");
    liveShelf = { h: s.h, row: s.row, key };
  }
  if (keep) scrollBy(0, document.documentElement.scrollHeight - h0); // stay on what was on screen
}

// Boring mode for chat's embeds: what's up now (liveRow), then the last 30 days' recordings chat had
// up for half an hour or more while Destiny was off, longest watched or newest first (remembered),
// each opened where chat started watching.
function renderEmbeds(): number {
  // Only what plays here: Kick recordings that Kick still keeps, one tile per recording.
  const now = Date.now() / 1000, groups = new Map<string, { rec: Rec; name: string; first: number; watched: number }>();
  for (const e of state.embeds) {
    if (e[4] || e[2] !== "kick" || e[1] < now - 30 * 86400) continue;
    const rec = kickRecording(e[3], e[0], e[1]);
    if (!rec) continue;
    const g = groups.get(rec.src) || { rec, name: e[3], first: Infinity, watched: 0 };
    const a = Math.max(e[0], rec.start), b = Math.min(e[1], rec.end);
    g.watched += b - a; g.first = Math.min(g.first, a);
    groups.set(rec.src, g);
  }
  const items = [...groups.values()].filter((g) => g.watched >= 1800)
    .sort(state.embedSort === "new" ? (a, b) => b.first - a.first : (a, b) => b.watched - a.watched);
  const urls = items.map(({ rec, name, first }) => kickUrl(rec, name, first));
  state.rows = urls.map((url) => ({ vods: [], url }));
  let grid: HTMLDivElement | null = null;
  startDrawing(items.length, (i, out) => {
    const { rec, name, first, watched } = items[i]!;
    if (!grid) {
      grid = document.createElement("div"); grid.className = "tiles";
      out.append(embedsHead(), grid);
    }
    const t = kickTile({ href: urls[i]!, name, title: rec.title, when: first, exp: rec.expires, watched, thumb: rec.thumb });
    t.dataset.i = String(i);
    if (i === state.sel) t.classList.add("sel");
    grid.append(t);
  }, items.length ? null : "No recordings that Kick still keeps.", () => 0, () => true, (i) => urls[i]!); // one stretch: no years to jump to
  eager = 0; // LIVE NOW goes on top, so its pictures are on screen first
  liveRow();
  tileWidth();
  return items.length;
}
function embedsHead(): HTMLDivElement {
  const h = document.createElement("div"), sorts = document.createElement("span");
  h.className = "month shelf"; h.textContent = "TOP EMBEDS · LAST 30 DAYS";
  sorts.className = "sorts";
  for (const [k, label, title] of [["watched", "MOST WATCHED", "Longest watched first"], ["new", "NEWEST", "Newest first"]] as const) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label; b.title = title; b.dataset.sort = k;
    b.setAttribute("aria-pressed", String(state.embedSort === k));
    b.onclick = () => {
      if (state.embedSort === k) return;
      state.embedSort = k; state.sel = -1; savePrefs(); redraw();
      guide.querySelector<HTMLElement>(`.sorts button[data-sort="${k}"]`)?.focus({ preventScroll: true });
    };
    sorts.append(b);
  }
  h.append(sorts);
  return h;
}

// Boring mode for one of CHANNELS (a community show): its Kick recordings while Kick keeps them, newest
// first, each with destiny.gg chat (The Blue Wave: only imreallyimportant's titled so). A show that also
// goes out on Destiny's own stream (a chapter pattern) lists those streams too, each opening at the show.
type ChannelItem = { rec: Rec; at?: undefined; v?: undefined } | { v: VodRecord; at: number; rec?: undefined };
function renderChannel(id: string): number {
  const now = Date.now() / 1000, show = showById(id);
  const items: ChannelItem[] = state.kick
    .filter((r) => r[3] > now && (show ? kickShow(r[0], r[5]) === show || (r[0] === "destiny" && !!show.chapter && showTitle(show, r[5])
      && !state.vods.some((v) => Math.min(streamEnd(v), r[2]) - Math.max(v.start, r[1]) > (r[2] - r[1]) / 2)) : r[0] === id))
    .map(([channel, start, end, expires, src, title, thumb]) => ({ rec: { channel, start, end, expires, src, title, thumb } }));
  if (show?.chapter) for (const v of state.vods) { const at = destinyShowAt(show, v); if (at !== null) items.push({ v, at }); }
  const startOf = (x: ChannelItem) => x.rec ? x.rec.start : x.v.start + x.at;
  items.sort((x, y) => startOf(y) - startOf(x));
  const urls = items.map((x) => x.rec ? kickUrl(x.rec, x.rec.channel, x.rec.start) : watchUrl(x.v.id, x.at));
  state.rows = items.map((x, i) => (x.v ? { vods: [x.v], url: urls[i]! } : { vods: [], url: urls[i]! }));
  let month: number | null = null, grid: HTMLDivElement | null = null;
  startDrawing(items.length, (i, out) => {
    const x = items[i]!, p = zoneParts(startOf(x), state.tz);
    if (p.y * 12 + p.m !== month || !grid) {
      month = p.y * 12 + p.m;
      grid = document.createElement("div"); grid.className = "tiles";
      out.append(monthHead(p.m, p.y), grid);
    }
    let t: HTMLAnchorElement;
    if (x.v) {
      const seg = x.at > 0 ? segments(x.v).find((s) => s.a <= x.at && x.at < s.e) ?? null : null; // 0: only the title says so
      t = tile(x.v, seg && { ...seg, a: x.at }, i);
    } else {
      const rec = x.rec, pos = state.positions[kickId(rec.src)];
      // Destiny's own (a show also on his stream, not uploaded yet) says so.
      t = kickTile({ href: pos ? kickUrl(rec, rec.channel, rec.start + pos.t) : urls[i]!, name: rec.channel === "destiny" ? `DESTINY · ${hm(rec.end - rec.start)}` : hm(rec.end - rec.start),
        title: rec.title, when: rec.start, exp: rec.expires, prog: pos ? pos.t / (rec.end - rec.start) * 100 : 0, thumb: rec.thumb });
      t.dataset.i = String(i);
      if (i === state.sel) t.classList.add("sel");
    }
    grid.append(t);
  }, items.length ? null : show?.chapter ? "No episodes found yet." : "No recordings that Kick still keeps.",
  (i) => zoneParts(startOf(items[i]!), state.tz).y, () => true, (i) => urls[i]!);
  return items.length;
}

// Boring mode for chat's movie nights (../lib/films.ts): a line per film, newest first, each opening
// chat as it was during it. The bar's search box finds among them here (filmBox), not in the streams.
let films: Film[] | null = null, filmsAsked: Promise<void> | null = null, filmsFailed = false;
const onMovies = () => state.view === "list" && state.channel === MOVIES;
/** A film's day and time in the viewer's zone; one with only a date keeps New York's, as it was logged. */
const filmParts = (f: Film) => zoneParts(f.at, f.dateOnly ? "America/New_York" : state.tz);
function loadFilms(): Promise<void> {
  return filmsAsked ??= fetch("data/movies.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() as Promise<FilmRow[]> : Promise.reject(new Error(String(r.status)))))
    .then((rows) => { films = rows.map(filmFrom); filmsFailed = false; }, () => { filmsAsked = null; filmsFailed = true; });
}
function renderFilms(): number {
  if (!films) {
    startDrawing(0, () => {}, filmsFailed ? "The list of movie nights didn't load. Reload to try again." : "Loading…", () => 0, () => true, () => null);
    if (!filmsFailed) void loadFilms().then(() => { if (onMovies() && !searching && active) render(); else unseen = true; });
    return 0;
  }
  const list = findFilms(films, state.filmFind, state.filmKind, (at) => { const p = zoneParts(at, state.tz); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; });
  const urls = list.map(filmUrl);
  state.rows = urls.map((url) => ({ vods: [], url }));
  let month: number | null = null, box: HTMLDivElement | null = null;
  startDrawing(list.length, (i, out) => {
    const f = list[i]!, p = filmParts(f);
    if (p.y * 12 + p.m !== month || !box) {
      month = p.y * 12 + p.m;
      box = document.createElement("div"); box.className = "tiles films";
      out.append(monthHead(p.m, p.y), box);
    }
    box.append(filmLine(f, urls[i]!, i));
  }, list.length ? null : "No films match.", (i) => filmParts(list[i]!).y, () => true, (i) => urls[i]!);
  guide.prepend(filmsHead());
  return list.length;
}
const HOW: Record<string, string> = { poll: "by vote", raffle: "by raffle", marbles: "by marbles" };
function filmLine(f: Film, url: string, i: number): HTMLDivElement {
  const row = document.createElement("div"), p = filmParts(f);
  row.className = "film" + (i === state.sel ? " sel" : ""); row.dataset.i = String(i);
  row.innerHTML = `<span class="d${p.dow === 0 || p.dow === 6 ? " wk" : ""}">${dayLabel(p)}</span><span class="m">${f.dateOnly ? "?" : clock(f.at)}</span>`
    + `<span class="ti"><a></a><i></i></span><span class="len">${f.minutes ? hm(f.minutes * 60) : ""}</span><span class="by"></span><span class="note"></span>`;
  const a = row.querySelector("a")!;
  a.href = url; a.textContent = f.title;
  a.title = f.dateOnly ? "DinkDonk only has the date: opens that day's chat" : "Chat as it was during this film";
  if (f.dateOnly) row.querySelector<HTMLElement>(".m")!.title = "DinkDonk only has the date";
  row.querySelector("i")!.textContent = f.year ? ` ${f.year}` : "";
  row.querySelector(".by")!.textContent = [f.conductor, f.picker && f.picker !== f.conductor ? `${f.picker}'s pick` : HOW[f.how] ?? ""].filter(Boolean).join(" · ");
  const note = row.querySelector<HTMLElement>(".note")!;
  note.textContent = f.notes; if (f.notes) note.title = f.notes;
  if (f.rating) {
    const r = document.createElement("a");
    r.className = "rate"; r.href = ratingUrl(f.rating); r.target = "_blank"; r.rel = "noopener"; r.textContent = "RATING";
    r.title = "How chat rated it, on DinkDonk"; r.setAttribute("aria-label", `How chat rated ${f.title}, on DinkDonk`);
    row.append(r);
  }
  return row;
}
function filmsHead(): HTMLDivElement {
  const box = document.createElement("div"), h = document.createElement("div"), kinds = document.createElement("span"), p = document.createElement("p");
  h.className = "month shelf"; h.textContent = "MOVIE NIGHTS";
  kinds.className = "sorts";
  for (const [k, label] of [["", "ALL"], ["film", "FILMS"], ["tv", "TV"]] as const) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label; b.dataset.kind = k;
    b.setAttribute("aria-pressed", String(state.filmKind === k));
    b.onclick = () => {
      if (state.filmKind === k) return;
      state.filmKind = k; state.sel = -1; render(); scrollTo(0, 0);
      guide.querySelector<HTMLElement>(`.sorts button[data-kind="${k}"]`)?.focus({ preventScroll: true });
    };
    kinds.append(b);
  }
  h.append(kinds);
  p.className = "films-about";
  p.innerHTML = `Chat as it was during each film. The film itself isn't here: play your own copy beside it. What was watched, and when, is from <a href="https://dinkdonk.mov/history" target="_blank" rel="noopener">DinkDonk</a>.`;
  box.append(h, p);
  return box;
}
/** The bar's search box finds films while MOVIES is up, and streams everywhere else. */
let filmBox = false, streamsPlaceholder = "", streamsLabel = "";
function boxFor() {
  const box = $<HTMLInputElement>("search"), on = onMovies();
  if (on === filmBox) return;
  filmBox = on;
  if (on) { streamsPlaceholder = box.placeholder; streamsLabel = box.getAttribute("aria-label") ?? ""; }
  box.placeholder = on ? "Film, person or date" : streamsPlaceholder;
  box.setAttribute("aria-label", on ? "Find a film by its title, who conducted or picked it, or its date (2024-02)" : streamsLabel);
  if (!on) state.filmFind = "";
  box.value = on ? state.filmFind : "";
  $("search-help").hidden = true;
}

// ---------- drawing a little at a time ----------
// Every year at once is tens of thousands of elements, so only what is near the screen is
// drawn: the newest months first, more as the page scrolls towards the end.
const AHEAD = 2500; // px below the window to have ready
type DrawItem = (i: number, out: DocumentFragment) => void;
const draw: { n: number; done: number; item: DrawItem | null; end: HTMLDivElement | null } = { n: 0, done: 0, item: null, end: null };
function monthHead(m: number, y: number): HTMLDivElement {
  const h = document.createElement("div");
  h.className = "month"; h.dataset.ym = `${y}-${pad(m)}`; h.textContent = `${MONTH[m - 1]} ${y}`;
  return h;
}
function startDrawing(n: number, item: DrawItem, empty: string | null, yearOf: (i: number) => number, hitOf: (i: number) => boolean, urlOf: (i: number) => string | null) {
  Object.assign(draw, { n, done: 0, item });
  // Year links: where each year's first item is (rows run newest first), and while searching or
  // filtering, how many streams that year match, jumping to the first match.
  const filtering = state.kind !== null;
  const first = new Map<number, number>(), hits = new Map<number, number>(), firstHit = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const y = yearOf(i);
    if (!first.has(y)) first.set(y, i);
    if (filtering && hitOf(i)) { hits.set(y, (hits.get(y) || 0) + 1); if (!firstHit.has(y)) firstHit.set(y, i); }
  }
  const years = $("years");
  years.textContent = "";
  if (first.size > 1) {
    years.append(filtering ? "MATCHES BY YEAR" : "JUMP TO");
    for (let [y, i] of first) {
      if (filtering) i = firstHit.get(y) ?? i;
      const b = document.createElement("button");
      b.type = "button"; b.textContent = String(y); b.title = `Scroll to ${y}`;
      b.dataset.y = String(y);
      if (filtering) {
        const c = document.createElement("span"); c.className = "n"; c.textContent = String(hits.get(y) || 0); b.append(c);
        b.disabled = !hits.get(y);
        b.title = `${hits.get(y) || 0} matching in ${y}`;
      }
      const at = i;
      b.onclick = () => {
        fill(at + 60); // and a screenful past it, so the year can scroll to the top
        guide.querySelector(`[data-i="${at}"]`)?.closest(".tiles, #guide > .row")?.previousElementSibling?.scrollIntoView();
        markYear();
      };
      years.append(b);
    }
  }
  // A random stream: from the matches while searching, otherwise from all of them.
  const random = document.createElement("button");
  random.type = "button"; random.className = "random"; random.textContent = "RANDOM";
  random.title = filtering ? "Play a random matching stream, from its match" : "Play a random stream";
  random.disabled = !draw.n || (filtering && !hits.size);
  random.onclick = () => {
    const pool: number[] = [];
    for (let i = 0; i < n; i++) if (!filtering || hitOf(i)) pool.push(i);
    for (let tries = 0; tries < 50 && pool.length; tries++) {
      const url = urlOf(pool[Math.floor(Math.random() * pool.length)]!);
      if (url) { go(url); return; }
    }
  };
  years.append(random);
  guide.textContent = "";
  if (empty) { const p = document.createElement("p"); p.className = "empty"; p.textContent = empty; guide.append(p); }
  guide.append(draw.end!);
  fill();
  markYear();
}
// Draws items up to index `upto` (or until the end marker is AHEAD px below the window).
function fill(upto = -1) {
  const t0 = performance.now(), end = draw.end, item = draw.item;
  if (!end || !item || searching) return; // hidden under the search page: its end would always look on screen
  while (draw.done < draw.n && (draw.done <= upto || end.getBoundingClientRect().top < innerHeight + AHEAD * pageZoom())) {
    const frag = document.createDocumentFragment();
    const stop = Math.min(draw.n, draw.done + 24);
    for (; draw.done < stop; draw.done++) item(draw.done, frag);
    end.before(frag);
    if (upto < 0 && performance.now() - t0 > 40) { requestAnimationFrame(() => fill()); break; } // keep scrolling smooth
  }
}
// The year being looked at, lit in the year links.
function markYear() {
  const top = Math.max(0, $("legend").getBoundingClientRect().bottom) + 60 * pageZoom();
  let ym: string | null = null;
  for (const h of guide.querySelectorAll<HTMLElement>(".month[data-ym]")) { if (h.getBoundingClientRect().top > top) break; ym = h.dataset.ym ?? null; }
  ym ??= guide.querySelector<HTMLElement>(".month[data-ym]")?.dataset.ym ?? null;
  for (const b of $("years").querySelectorAll<HTMLElement>("button[data-y]")) b.setAttribute("aria-current", String(!!ym && ym.startsWith(b.dataset.y + "-")));
}

// ---------- the search page ----------
// While the box has words in it, the overview gives way to the search page (search-view.ts, loaded
// then): the overview stays underneath as it was, and BACK, Esc, emptying the box or the browser's
// Back returns to it at the same place. Typing the first words adds a history entry; the rest of the
// typing replaces it.
type SearchMod = typeof import("./search-view");
let searchMod: Promise<SearchMod> | null = null;
let searching = false, typed = false, tipsOpen = false;
let pushed = false; // the search page has its own history entry (Back leaves it)
let browseY = 0;    // where the overview was scrolled to
let unseen = false; // the overview changed while hidden: drawn on the way back
let searchTimer: ReturnType<typeof setTimeout> | undefined;
const loadSearch = () => (searchMod ??= import("./search-view").then((m) => {
  m.initSearch({
    vods: () => state.vods, kick: () => state.kick, segments,
    when: (start) => { const p = zoneParts(start, state.tz); return `${p.y} ${dayLabel(p)} ${clock(start)}`; },
  });
  return m;
}));

/** The browser tab: the search while searching, otherwise the site's name. */
function pageTitle() {
  const q = searching ? $<HTMLInputElement>("search").value.trim() : "";
  document.title = q ? `${q} · Search · DGG DVR` : "DGG DVR";
}

function showSearchPage() {
  if (searching) return;
  searching = true;
  tip.hidden = true; armed = null;
  $("guide-view").classList.add("searching");
  scrollTo(0, 0);
}

/** The search page for the address's search (a link, Back or Forward). */
function openSearch(u: URLSearchParams) {
  if (!searching) browseY = 0;
  showSearchPage();
  pageTitle();
  void loadSearch().then((m) => { const p = m.paramsOf(u); if (p) m.showSearch(p, false, true); });
}

/** The words typed: the search page for them. */
function searchFor(q: string) {
  const u = new URL(location.href);
  u.searchParams.set("q", q);
  if (!searching) {
    browseY = scrollY;
    history.replaceState({ ...(history.state as object | null), y: scrollY }, "");
    history.pushState(null, "", u);
    pushed = true;
    showSearchPage();
  } else history.replaceState(history.state, "", u);
  pageTitle();
  void loadSearch().then((m) => { const p = m.paramsOf(new URL(location.href).searchParams); if (p) m.showSearch(p, typed); });
}

/** Back to the overview, where it was. */
function leaveSearch() {
  searching = false; pushed = false; tipsOpen = false;
  clearTimeout(searchTimer);
  $("guide-view").classList.remove("searching");
  $<HTMLInputElement>("search").value = "";
  $("search-help").hidden = true;
  pageTitle();
  const u = new URL(location.href);
  for (const k of ["q", "tab", "kind", "when"]) u.searchParams.delete(k);
  history.replaceState(history.state, "", u);
  if (unseen || !guide.childElementCount) { unseen = false; render(); }
  while (draw.done < draw.n && document.documentElement.scrollHeight < browseY + innerHeight * 2) fill(draw.done + 24);
  scrollTo(0, browseY);
  fill(); markYear();
}

/** BACK: the history entry before the search page, if it made one; otherwise just the overview. */
function back() {
  if (pushed) history.back(); else leaveSearch();
}

function render() {
  const view = $("guide-view");
  view.dataset.view = state.view;
  state.embHits = 0; state.cur = -1; tip.hidden = true; armed = null; eager = 0; closeAsk(); // a tooltip from before would stay stuck
  view.dataset.channel = state.view === "list" ? state.channel : "";
  boxFor();
  const shown = state.view === "list" ? renderList() : renderGuide();
  syncUrl();
  const hours = Math.round(state.vods.reduce((n, v) => n + v.duration, 0) / 3600);
  for (const b of $("channels").querySelectorAll<HTMLElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.channel === state.channel));
  if (onMovies()) $("count").textContent = !films ? "" : shown === films.length ? `${shown.toLocaleString("en")} FILMS AND EPISODES` : `${shown.toLocaleString("en")} OF ${films.length.toLocaleString("en")}`;
  else if (state.view === "list" && state.channel === EMBEDS) $("count").textContent = `${shown} RECORDINGS`;
  else if (state.view === "list" && state.channel) $("count").textContent = `${shown} ${(showById(state.channel)?.name ?? state.channel).toUpperCase()} ${showById(state.channel)?.chapter ? "EPISODES" : "RECORDINGS"}`;
  else if (showPicked()) $("count").textContent = `${shown} ${state.view === "clock" ? (shown === 1 ? "DAY" : "DAYS") : shown === 1 ? "STREAM" : "STREAMS"} WITH ${showPicked()!.name.toUpperCase()}`;
  else $("count").textContent = state.kind !== null
    ? `${shown} OF ${state.vods.length} STREAMS MATCH`
    : `${state.vods.length} STREAMS · ${hours.toLocaleString("en")} H`;
  $("view-list").setAttribute("aria-pressed", String(state.view === "list"));
  $("view-clock").setAttribute("aria-pressed", String(state.view === "clock"));
  $("view-stream").setAttribute("aria-pressed", String(state.view === "stream"));
  const embeds = $<HTMLSelectElement>("embeds");
  embeds.value = String(state.embedRank);
  embeds.disabled = state.view !== "clock";
  $("legend-note").textContent = touch.matches ? (state.view === "list" ? "" : "TAP A SEGMENT TO SEE IT, AGAIN TO PLAY")
    : state.view === "list" ? "↑↓←→ ENTER" : "CLICK A SEGMENT TO PLAY · ↑↓←→ ENTER";
  $("gfilters").classList.toggle("on", picking()); // a kind or show picked while they're folded away
  [...$("legend").querySelectorAll("button.kind")].forEach((b, i) => b.setAttribute("aria-pressed", String(state.kind === i)));
  for (const b of $("legend").querySelectorAll<HTMLElement>("button.show")) b.setAttribute("aria-pressed", String(state.show === b.dataset.show));
  $("legend-play").hidden = state.view !== "clock" || state.embedRank < 0;
  liveBadge();
}

// ---------- interaction ----------
function tipText(b: Block): DocumentFragment {
  const f = document.createDocumentFragment();
  const line = (cls: string, text: string) => { const s = document.createElement("div"); if (cls) s.className = cls; s.textContent = text; f.append(s); };
  if (b.emb && b.rank === -2) {
    const l = liveSpan();
    line("k", b.live ? "Destiny · live now" : "Destiny · just ended · Kick's recording");
    if (l) line("", l.title);
    if (b.live) line("m", `Live since ${clock(l ? l.a : b.abs)} ${zoneShort()} (${hm(Date.now() / 1000 - (l ? l.a : b.abs))}) · ${touch.matches ? "Tap again" : "Click"} to watch from that moment with destiny.gg chat; LIVE at the top starts from the beginning`);
    else line("m", `${clock(b.abs)}–${clock(b.end)} ${zoneShort()} · ${b.href ? `${touch.matches ? "Tap again" : "Click"} to watch Kick's copy with destiny.gg chat; ` : ""}the full recording turns up here within the hour`);
  } else if (b.emb && b.rank < 0 && b.rec) {
    line("k", "Destiny · Kick's recording · not on YouTube yet");
    if (b.rec.title) line("", b.rec.title);
    line("m", `${clock(b.rec.start)}–${clock(b.rec.end)} ${zoneShort()} · ${touch.matches ? "Tap again" : "Click"} to watch it with destiny.gg chat; OmniBased's upload with chapters replaces it when it's in`);
  } else if (b.emb && b.top) {
    const e = b.top, how = touch.matches ? "Tap again" : "Click";
    line("k", `${["Top", "2nd", "3rd"][b.rank || 0]} embed now · ${e.where} · ${e.platform === "youtube" ? "YouTube" : e.id}`);
    if (e.title) line("", e.title);
    line("m", `${e.count} in destiny.gg chat ${e.count === 1 ? "is" : "are"} watching it · ${b.ext ? `${how} to open it on destiny.gg's bigscreen (new tab)`
      : e.platform === "kick" ? `${how} to watch Kick's recording of it so far, from that moment, with destiny.gg chat` : `${how} to watch it here, live, with destiny.gg chat`}`);
  } else if (b.emb && b.show) {
    const where = b.rec ? b.rec.channel : b.platform === "youtube" ? "YouTube" : b.platform;
    line("k", `${b.show.name} · community show${where.toLowerCase() !== b.show.name.toLowerCase() ? ` · ${where}` : ""}`);
    if (b.rec?.title) line("", b.rec.title);
    line("m", `${clock(b.abs)}–${clock(b.end)} ${zoneShort()}`);
    if (b.rec) {
      const x = zoneParts(b.rec.expires, state.tz);
      line("m", `${touch.matches ? "Tap again" : "Click"} to watch Kick's recording with destiny.gg chat · Kick keeps it until ${x.y}-${pad(x.m)}-${pad(x.d)}`);
    } else line("m", "Drawn whichever embed is picked");
  } else if (b.emb) {
    line("k", `${["Top", "2nd", "3rd"][b.rank || 0]} embed · ${b.platform} · ${b.text}`);
    line("m", `${clock(b.abs)}–${clock(b.end)} ${zoneShort()}, while Destiny was offline`);
    if (!b.rec && !b.href) line("m", `No recording of it here · ${touch.matches ? "Tap again" : "Click"} for destiny.gg chat from that moment, without video`);
    if (b.rec) {
      const x = zoneParts(b.rec.expires, state.tz);
      if (b.rec.title) line("", b.rec.title);
      line("m", `${touch.matches ? "Tap again" : "Click"} to watch ${b.text}'s Kick VOD with destiny.gg chat · Kick keeps it until ${x.y}-${pad(x.m)}-${pad(x.d)}`);
    }
  } else {
    const kind = b.kind >= 0 ? KINDS[b.kind]![0] : "Stream";
    line("k", `${kind} · ${hms(b.a)}–${hms(b.e)}`);
    line("", chapterBody(b.text));
    const p = zoneParts(b.v.start, state.tz);
    line("m", `${DAY[p.dow]} ${p.y}-${pad(p.m)}-${pad(p.d)} · started ${b.v.source === "live" ? "~" : ""}${clock(b.v.start)} · ${cleanTitle(b.v.title)}`);
    if (b.v.source === "live") line("m", ROUGH);
  }
  return f;
}
// The tooltip for a block, near (x, y) in the window, kept inside it.
function placeTip(el: Element, clientX: number, clientY: number) {
  tip.textContent = ""; tip.append(tipText(blockOf.get(el)!)); tip.hidden = false;
  // Measure at the top-left, where it has its full width, then keep it inside the window.
  tip.style.left = "0px"; tip.style.top = "0px";
  const z = pageZoom(), cx = clientX / z, cy = clientY / z; // in page pixels, like the tip
  const w = tip.offsetWidth, h = tip.offsetHeight, vw = document.documentElement.clientWidth / z, vh = document.documentElement.clientHeight / z;
  const x = cx + 12 + w + 8 > vw ? cx - w - 12 : cx + 12;
  const y = cy + 16 + h + 8 > vh ? cy - h - 10 : cy + 16;
  tip.style.left = Math.max(8, Math.min(x, vw - w - 8)) + "px";
  tip.style.top = Math.max(8, Math.min(y, vh - h - 8)) + "px";
}
// A block chat watched that we have no recording of: a small panel by it offers destiny.gg chat
// from that moment without video (player/clock.ts), from 15 minutes before the block to 15 after.
let ask: HTMLElement | null = null;
function closeAsk() { if (ask) { ask.remove(); ask = null; } }
function askChat(b: EmbedBlock, at: number, clientX: number, clientY: number) {
  closeAsk(); tip.hidden = true; armed = null;
  const name = `${b.text} on ${b.platform}`;
  const p = document.createElement("div");
  p.id = "gask"; p.setAttribute("role", "dialog"); p.setAttribute("aria-label", "Chat replay without video");
  const line = (cls: string, text: string) => { const d = document.createElement("div"); d.className = cls; d.textContent = text; p.append(d); };
  line("k", `${b.platform} · ${b.text}`);
  line("", "There's no recording of this here.");
  line("m", `Open destiny.gg chat from ${clock(at)} ${zoneShort()}, without video? Sync it to the stream by hand.`);
  const keys = document.createElement("div"); keys.className = "keys";
  const open = document.createElement("a");
  open.className = "go"; open.textContent = "OPEN CHAT REPLAY";
  open.href = clockUrl(b.abs - 900, b.end - b.abs + 1800, at, name);
  open.onclick = (e) => { e.preventDefault(); closeAsk(); go(open.href); };
  const cancel = document.createElement("button");
  cancel.type = "button"; cancel.textContent = "CANCEL"; cancel.onclick = closeAsk;
  keys.append(open, cancel); p.append(keys);
  $("guide-view").append(p);
  // Placed like the tooltip: beside the click, inside the window.
  const z = pageZoom(), cx = clientX / z, cy = clientY / z;
  const w = p.offsetWidth, h = p.offsetHeight, vw = document.documentElement.clientWidth / z, vh = document.documentElement.clientHeight / z;
  p.style.left = Math.max(8, Math.min(cx - 20, vw - w - 8)) + "px";
  p.style.top = Math.max(8, cy + 12 + h + 8 > vh ? cy - h - 12 : cy + 12) + "px";
  open.focus();
  ask = p;
}
const tipAt = (el: Element) => { const r = el.getBoundingClientRect(); placeTip(el, r.left + Math.min(r.width / 2, 40), r.bottom); };
// Touch screens have no hover: the first tap on a segment shows what it is, the second plays it.
let armed: Element | null = null;

function select(i: number, where: ScrollLogicalPosition = "nearest") {
  const rows = state.rows;
  if (!rows.length) return;
  state.sel = Math.max(0, Math.min(rows.length - 1, i));
  fill(state.sel);
  guide.querySelectorAll(".sel").forEach((r) => r.classList.remove("sel"));
  const row = guide.querySelector(`[data-i="${state.sel}"]`);
  if (row) { row.classList.add("sel"); row.scrollIntoView({ block: where }); }
  pick(-1);
}
// ←→ walk the segments and embeds of the selected row, left to right; ↑↓ keep to the same time.
const blocksOf = (i: number) => [...(guide.querySelector(`.row[data-i="${i}"]`)?.querySelectorAll(".blk") || [])].sort((a, b) => blockOf.get(a)!.x - blockOf.get(b)!.x);
function pick(j: number) {
  guide.querySelectorAll(".blk.cur").forEach((x) => x.classList.remove("cur"));
  const bl = blocksOf(state.sel);
  state.cur = j < 0 || !bl.length ? -1 : Math.min(bl.length - 1, j);
  if (state.cur < 0) { tip.hidden = true; return; }
  bl[state.cur]!.classList.add("cur"); tipAt(bl[state.cur]!);
}
const mid = (el: Element) => { const b = blockOf.get(el)!; return b.x + b.w / 2; };
const nearest = (bl: Element[], x: number) => bl.reduce((best, el, j) => (Math.abs(mid(el) - x) < Math.abs(mid(bl[best]!) - x) ? j : best), 0);
function moveRow(d: number) {
  const cur = state.cur >= 0 ? blocksOf(state.sel)[state.cur] : undefined;
  const was = cur ? blockOf.get(cur) : undefined;
  select(state.sel + d);
  const bl = blocksOf(state.sel);
  if (was && bl.length) pick(nearest(bl, was.x + was.w / 2));
}
// Boring mode: ↑↓ go to the tile above or below on screen (months break the grid, so by position),
// or into a shelf that lies between.
function moveTile(d: number) {
  if (state.sel < 0) { const s = shelves()[0]; if (d > 0 && s && isFirst(s)) shelfFocus(s, 0); else select(0); return; }
  fill(state.sel + 40);
  const cur = guide.querySelector(`.tile[data-i="${state.sel}"]`);
  if (!cur) { select(state.sel + d); return; }
  step(cur.getBoundingClientRect().top, midX(cur), d);
}
/** From the row of tiles at `y`, a row down (d 1) or up (-1), nearest `cx`: a shelf's or the grid's. */
function step(y: number, cx: number, d: number) {
  const past = (el: Element) => { const t = el.getBoundingClientRect().top; return d > 0 ? t > y + 5 : t < y - 5; };
  let best: HTMLElement | null = null, top: number | null = null, dx = Infinity;
  for (const t of guide.querySelectorAll<HTMLElement>(".tile[data-i]")) {
    if (!past(t)) continue; // not in a row past this one
    const q = t.getBoundingClientRect();
    const closer = top === null || (d > 0 ? q.top < top - 5 : q.top > top + 5);
    if (!closer && Math.abs(q.top - top!) > 5) continue; // a row further away
    const x = Math.abs(q.left + q.width / 2 - cx);
    if (closer || x < dx) { best = t; top = q.top; dx = x; }
  }
  const between = shelves().filter(past), s = d > 0 ? between[0] : between.at(-1);
  if (s && (top === null || (d > 0 ? s.getBoundingClientRect().top < top : s.getBoundingClientRect().top > top))) { shelfFocus(s, cx); return; }
  if (!best) return;
  (document.activeElement as HTMLElement | null)?.blur();
  select(+best.dataset.i!);
}
// The shelves by keyboard: ↑↓ from the rows beside one reach it and leave it, ←→ move along it, Enter opens.
const shelves = () => [...guide.querySelectorAll<HTMLElement>(".tiles.continue:not([hidden])")].filter((r) => r.querySelector("a.tile"));
const isFirst = (row: Element) => guide.children[1] === row; // under its heading, nothing above
const midX = (el: Element) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
function shelfFocus(row: HTMLElement, cx: number) {
  const tiles = [...row.querySelectorAll<HTMLElement>("a.tile")], box = row.getBoundingClientRect();
  let i = 0, best = Infinity;
  tiles.forEach((t, j) => {
    const r = t.getBoundingClientRect();
    if (r.right < box.left || r.left > box.right) return; // scrolled out of sight
    const dx = Math.abs(r.left + r.width / 2 - cx);
    if (dx < best) { best = dx; i = j; }
  });
  guide.querySelectorAll(".sel").forEach((r) => r.classList.remove("sel"));
  state.sel = -1;
  tiles[i]!.focus({ preventScroll: true });
  tiles[i]!.scrollIntoView({ block: "nearest", inline: "nearest" });
  // Keep the shelf's heading in sight too; one on top takes the page back to the top.
  if (isFirst(row)) scrollTo({ top: 0 });
  else row.previousElementSibling?.scrollIntoView({ block: "nearest" });
}
function shelfKey(e: KeyboardEvent, row: HTMLElement) {
  const tiles = [...row.querySelectorAll<HTMLElement>("a.tile")];
  const target = e.target as Element;
  const cur = (target.closest(".cw")?.querySelector<HTMLElement>("a.tile") || target.closest<HTMLElement>("a.tile"))!;
  const i = tiles.indexOf(cur), cx = midX(cur);
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const t = tiles[Math.max(0, Math.min(tiles.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))]!;
    t.focus({ preventScroll: true }); t.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  step(row.getBoundingClientRect().top, cx, e.key === "ArrowDown" ? 1 : -1);
}
function openBlock(el: Element) {
  const b = blockOf.get(el)!;
  if (b.emb) {
    if (b.ext) window.open(b.href, "_blank", "noopener"); else if (b.rec) go(kickUrl(b.rec, b.text, b.abs)); else if (b.href) go(b.href);
    else { const r = el.getBoundingClientRect(); askChat(b, b.abs, r.left + Math.min(r.width / 2, 40), r.bottom); }
  }
  else go(watchUrl(b.v.id, b.at));
}

// Time zone: the browser's own by default, or one the viewer picks.
const zoneShort = () => new Intl.DateTimeFormat("en-US", { timeZone: zoneName(state.tz), timeZoneName: "short" }).formatToParts(new Date()).find((x) => x.type === "timeZoneName")!.value;
// The list holds the common zones; "Other zone…" opens a search over all of them.
function zonePicker() {
  const sel = $<HTMLSelectElement>("tz"), find = $<HTMLInputElement>("tz-find"), { common, all } = zoneOptions();
  const opt = (value: string, text: string) => { const o = document.createElement("option"); o.value = value; o.textContent = text; return o; };
  sel.append(opt("", `Auto (${browserZone()})`), ...common.map(([z, n]) => opt(z, `${n} (${z})`)));
  const more = all.length ? opt("*", "Other zone… (search)") : null;
  if (more) { sel.append(more); $("tz-all").append(...all.map((z) => opt(z, z.replace(/_/g, " ")))); }
  const keep = () => { if (state.tz && ![...sel.options].some((o) => o.value === state.tz)) sel.insertBefore(opt(state.tz, state.tz.replace(/_/g, " ")), more); };
  keep();
  sel.value = state.tz;
  const close = () => { find.hidden = true; sel.hidden = false; };
  sel.onchange = () => {
    if (sel.value === "*") { sel.value = state.tz; sel.hidden = true; find.hidden = false; find.value = ""; find.focus(); return; }
    state.tz = sel.value; savePrefs(); render();
  };
  const choose = () => {
    const q = find.value.trim().toLowerCase().replace(/ /g, "_");
    if (!q) return;
    const z = all.find((x) => x.toLowerCase() === q) || all.find((x) => x.toLowerCase().split("/").pop()!.startsWith(q)) || all.find((x) => x.toLowerCase().includes(q));
    if (!z) return;
    state.tz = z; keep(); sel.value = z; close(); savePrefs(); render();
  };
  find.addEventListener("change", choose);
  find.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); choose(); } else if (e.key === "Escape") { close(); sel.focus(); } });
  find.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== find) close(); }, 150));
}

/** Sets the overview up on its page: everything guide.js did when it loaded. */
export function initGuide(): void {
  guide = $("guide"); tip = $("gtip");
  touch = matchMedia("(hover: none)");
  initState();
  dismissed = stored<Record<string, number>>("dvr:dismissed", {});
  draw.end = document.createElement("div");
  draw.end.className = "draw-end";

  addEventListener("resize", () => { if (active && state.view === "list") tileWidth(); });
  let fillQueued = false;
  addEventListener("scroll", () => { if (active && !fillQueued) { fillQueued = true; requestAnimationFrame(() => { fillQueued = false; if (active) { fill(); markYear(); } }); } }, { passive: true });
  addEventListener("resize", () => { if (active) fill(); });

  guide.addEventListener("mousemove", (e) => {
    if (touch.matches) return;
    const el = (e.target as Element).closest(".blk");
    if (!el) { if (state.cur < 0) tip.hidden = true; return; }
    placeTip(el, e.clientX, e.clientY);
  });
  guide.addEventListener("load", (e) => { if ((e.target as Element).tagName === "IMG") (e.target as Element).classList.add("in"); }, true); // fade in
  guide.addEventListener("mouseleave", () => { if (state.cur < 0) tip.hidden = true; });
  addEventListener("scroll", () => { if (armed) { armed = null; tip.hidden = true; } closeAsk(); }, { passive: true });
  document.addEventListener("pointerdown", (e) => { if (ask && !ask.contains(e.target as Node)) closeAsk(); }, true);
  document.addEventListener("keydown", (e) => { if (ask && e.key === "Escape") { e.stopPropagation(); closeAsk(); } }, true);
  guide.addEventListener("click", (e) => {
    const any = (e.target as Element).closest(".blk");
    if (touch.matches && any && armed !== any) { e.preventDefault(); armed = any; tipAt(any); return; }
    if (!any && armed) { armed = null; tip.hidden = true; }
    const bare = (e.target as Element).closest("span.blk");
    const bb = bare ? blockOf.get(bare) : undefined;
    if (bare && bb?.emb) { // chat watched it, and there's no recording: chat alone, if wanted
      const r = bare.getBoundingClientRect();
      askChat(bb, bb.abs + (e.clientX - r.left) / r.width * (bb.end - bb.abs), e.clientX, e.clientY);
      return;
    }
    const el = (e.target as Element).closest("a.blk");
    const b = el ? blockOf.get(el) : undefined;
    if (el && b?.emb && b.top) { // chat's embed now: Kick's recording from the moment clicked; the others as linked
      if (b.ext) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), at = b.abs + (e.clientX - r.left) / r.width * (b.end - b.abs);
      go(embedTarget(b.top, topStart(b.top, at)).href);
      return;
    }
    if (!el || !b || (!b.emb && b.kind >= 0) || (b.emb && !b.rec && b.rank !== -2)) return;
    // An embed, or a stream with no breakdown: start where it was clicked.
    e.preventDefault();
    const r = el.getBoundingClientRect(), f = (e.clientX - r.left) / r.width;
    if (b.emb && b.rank === -2) { const u = liveUrl(b.abs + f * (b.end - b.abs)); if (u) go(u); return; }
    go(b.emb ? kickUrl(b.rec!, b.text, b.abs + f * (b.end - b.abs)) : watchUrl(b.v.id, b.at + f * b.w));
  });

  document.addEventListener("keydown", (e) => {
    if (!active || searching || (e.target as Element).closest("input, select, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
    const grid = state.view !== "list";
    const inShelf = (e.target as Element).closest<HTMLElement>(".tiles.continue");
    if (inShelf && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) { e.preventDefault(); shelfKey(e, inShelf); return; }
    if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); if (grid) moveRow(1); else moveTile(1); }
    else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); if (grid) moveRow(-1); else moveTile(-1); }
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const d = e.key === "ArrowRight" ? 1 : -1;
      if (!grid) { select(state.sel + d); return; }
      if (state.sel < 0) select(0);
      const n = blocksOf(state.sel).length;
      if (n) pick(state.cur < 0 ? (d > 0 ? 0 : n - 1) : Math.max(0, state.cur + d));
    } else if (e.key === "Enter" && state.sel >= 0) {
      if (grid && state.cur >= 0) { const el = blocksOf(state.sel)[state.cur]; if (el) openBlock(el); return; }
      const row = state.rows[state.sel];
      if (!row) return;
      if (row.url) { go(row.url); return; }
      const v = row.vods[0];
      if (v) go(watchUrl(v.id, state.positions[v.id] ? state.positions[v.id]!.t : 0));
    } else if (e.key === "Escape" && state.cur >= 0) pick(-1);
    else if (e.key === "/") { e.preventDefault(); $("search").focus(); }
  });

  zonePicker();
  for (const v of VIEWS) $(`view-${v}`).onclick = () => { state.view = v; state.sel = -1; savePrefs(); render(); };
  for (const b of $("channels").querySelectorAll<HTMLElement>("button"))
    b.onclick = () => { state.channel = b.dataset.channel!; state.sel = -1; render(); scrollTo(0, 0); };
  $("embeds").onchange = () => { state.embedRank = Number($<HTMLSelectElement>("embeds").value); savePrefs(); render(); };
  const search = $<HTMLInputElement>("search");
  // The transcript search across streams, for those let in (../lib/access.ts): the box, its help
  // card and the SAID ON STREAM tab say so. Everyone else searches chapters and titles.
  if (saidSearch()) {
    search.placeholder = "Search what was said";
    search.setAttribute("aria-label", "Search what was said on stream, chapter names and titles");
    for (const el of document.querySelectorAll<HTMLElement>("[data-said]")) el.hidden = el.dataset.said === "off";
  }
  // What the box searches: shown while it's focused and empty, with examples to click and how much
  // of the archive has transcripts (said.ts's list, fetched the first time).
  const help = $("search-help");
  const showHelp = () => {
    if (filmBox) { help.hidden = true; return; }
    help.hidden = !tipsOpen && (!!search.value.trim() || document.activeElement !== search);
    $("search-tips").setAttribute("aria-expanded", String(tipsOpen));
    if (!help.hidden && !help.dataset.cover && saidSearch()) {
      help.dataset.cover = "1";
      void import("../lib/said").then((m) => m.loadIndex()).then((ix) => {
        $("said-cover").textContent = `${ix.streams.length.toLocaleString("en")} of ${(state.vods.length || ix.streams.length).toLocaleString("en")} streams`;
      }, () => { delete help.dataset.cover; });
    }
  };
  search.addEventListener("focus", showHelp);
  search.addEventListener("blur", () => { if (!tipsOpen) help.hidden = true; });
  // Searches once typing pauses (each search draws the search page and fetches transcript lines), at
  // once on Enter or an example clicked; the box emptied goes back to the overview.
  const PAUSE = 350;
  const runSearch = () => {
    clearTimeout(searchTimer);
    if (filmBox) {
      if (search.value === state.filmFind) return;
      state.filmFind = search.value; state.sel = -1; render(); scrollTo(0, 0);
      return;
    }
    const q = search.value.trim();
    if (!q) { if (searching) leaveSearch(); return; }
    searchFor(q);
  };
  search.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && filmBox) { search.value = ""; runSearch(); }
    else if (e.key === "Escape") { if (!help.hidden) { tipsOpen = false; showHelp(); } else if (searching) back(); }
    else if (e.key === "Enter") { e.preventDefault(); typed = true; runSearch(); }
  });
  help.addEventListener("mousedown", (e) => e.preventDefault()); // keeps the box focused while an example is clicked
  for (const b of help.querySelectorAll<HTMLButtonElement>("button[data-q]")) b.onclick = () => {
    search.value = b.dataset.q!; typed = true; tipsOpen = false; showHelp(); runSearch();
  };
  search.addEventListener("input", () => {
    typed = true;
    showHelp();
    clearTimeout(searchTimer);
    if (!search.value.trim()) runSearch();
    else searchTimer = setTimeout(runSearch, filmBox ? 120 : PAUSE);
  });
  // The search page's own keys: BACK (or Esc) to the overview, SEARCH TIPS for the syntax.
  $("search-back").onclick = back;
  const tips = $("search-tips");
  tips.onclick = () => { tipsOpen = !tipsOpen; showHelp(); };
  document.addEventListener("mousedown", (e) => {
    if (tipsOpen && !(e.target as Element).closest(".search-wrap, #search-tips")) { tipsOpen = false; showHelp(); }
  });
  document.addEventListener("keydown", (e) => {
    if (active && searching && e.key === "Escape" && !(e.target as Element).closest("input, select, textarea")) back();
  });
  KINDS.forEach(([name, color], i) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "kind"; b.title = `Show only ${name}`;
    b.innerHTML = `<i style="background:${color}"></i>`;
    b.append(name.toUpperCase());
    b.onclick = () => { state.kind = state.kind === i ? null : i; state.show = null; render(); };
    $("legend").append(b);
  });
  // Community shows (../lib/shows.ts) in the timeline views: only that one, its days and Destiny's chapters of it.
  for (const s of SHOWS.filter((x) => x.colors)) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "show"; b.dataset.show = s.id; b.title = `Show only ${s.name}: its days, and Destiny's streams it was on`;
    b.innerHTML = `<i style="background:${s.colors![0]};box-shadow:inset 0 -3px 0 ${s.colors![1]}"></i>`;
    b.append(s.name.toUpperCase());
    b.onclick = () => { state.show = state.show === s.id ? null : s.id; state.kind = null; render(); };
    $("legend").append(b);
  }
  $("legend").insertAdjacentHTML("beforeend", `<span class="play" id="legend-play" title="A Kick recording chat watched, which Kick still keeps: it plays here, with destiny.gg chat">▶ PLAYS HERE</span><span class="note" id="legend-note"></span><span id="legend-end"><span id="years"></span></span>`);
  $("years").before($("count")); // the count and JUMP TO keep together at the row's end
  const stuck = new ResizeObserver(() => {
    if (!active) return; // hidden: 0 high
    document.body.style.setProperty("--bar-h", $("gbar").offsetHeight + "px");
    document.body.style.setProperty("--legend-h", $("legend").offsetHeight + "px");
  });
  stuck.observe($("gbar")); stuck.observe($("legend"));

  // A link with a search (?q=): the search page's code, the transcripts' list and the words' index
  // shards start with the stream list, so what was said can be shown sooner.
  const linked = params.get("q")?.trim();
  if (linked) { void loadSearch(); if (saidSearch()) void import("../lib/said").then((m) => m.search(linked)).catch(() => {}); }
  loaded = (async () => {
    state.positions = stored<Record<string, Position>>("dvr:positions", {});
    // First the list without its chapters (data/tapes.json, 65 KB gzipped, made at build for the
    // player), so the overview draws at once; the full list (700 KB, nearly all chapters) follows and
    // fills in the strips, the 24 h view's segments and chapter search (withChapters). In the list it
    // waits for the pictures on screen, so on a slow line it doesn't take their bandwidth.
    let fullAsked: () => void = () => {};
    const asked = state.view === "list" ? new Promise<void>((r) => { fullAsked = r; setTimeout(r, 4000); }) : Promise.resolve();
    // Checked with the server, not taken from the browser's copy: the version check that follows
    // takes what it finds as the start, so lists up to 10 minutes old would stay until the next change.
    const fresh = { cache: "no-cache" } as const;
    const full = asked.then(() => fetch("data/vods.json", fresh)).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.json() as Promise<VodRecord[]>; });
    const [rows, embeds, kick, hashes] = await Promise.all([
      fetch("data/tapes.json", fresh).then((r) => r.json() as Promise<TapeRow[]>),
      fetch("data/embeds.json", fresh).then((r) => (r.ok ? r.json() as Promise<EmbedRecord[]> : [])).catch((): EmbedRecord[] => []),
      fetch("data/kick-vods.json", fresh).then((r) => (r.ok ? r.json() as Promise<KickRecord[]> : [])).catch((): KickRecord[] => []),
      fetch("data/thumbs.json", fresh).then((r) => (r.ok ? r.json() as Promise<Record<string, string>> : {})).catch(() => ({})),
      fetchLive(),
    ]);
    whileVisible(() => void liveTick(), 60000);
    void checkVersion();
    whileVisible(() => void checkVersion(), 5 * 60000, 60000);
    thumbs = hashes;
    state.vods = rows.map(fromRow).sort((a, b) => b.start - a.start);
    state.embeds = embeds;
    state.kick = kick;
    stamp = savedStamp();
    // Opened on a search: the search page; the overview is drawn when it's left.
    const sp = new URLSearchParams(location.search);
    if (sp.get("q")?.trim()) { search.value = sp.get("q")!.trim(); openSearch(sp); fullAsked(); }
    else if (state.view === "list") { render(); void picturesShown().then(fullAsked); } // the other views are segments and nothing else: they wait
    void full.then(withChapters, () => { if (!guide.childElementCount && !searching) render(); }) // without chapters, then
      .then(() => pickAt(Number(params.get("at"))));
  })();
  pasteBox($<HTMLFormElement>("gpaste-form"), $<HTMLInputElement>("gpaste"));
  $("lives").after(themeSwitch());
  // Phones: FILTERS opens what's folded away (guide.css), and keeps it open next time.
  const filters = $("gfilters"), view = $("guide-view");
  const setFilters = (open: boolean) => { view.classList.toggle("filters", open); filters.setAttribute("aria-expanded", String(open)); };
  setFilters(stored("dvr:filters-open", false));
  filters.addEventListener("click", () => { const open = !view.classList.contains("filters"); setFilters(open); store("dvr:filters-open", open); });
  setZoom(stored("dvr:zoom", 1));
  $("gzoom").addEventListener("click", () => { setZoom(ZOOMS[(ZOOMS.indexOf(zoom) + 1) % ZOOMS.length]!); store("dvr:zoom", zoom); });
  const ticks = $("ticks");
  guide.addEventListener("scroll", () => { ticks.style.transform = guide.scrollLeft ? `translateX(${-guide.scrollLeft}px)` : ""; }, { passive: true });
}

// ---------- keeping up to date ----------
// The build writes data/version.json, {data, code}: a hash of the lists this page reads and one of its
// code (astro.config.mjs). It's asked every 5 minutes while the page is visible. New lists are fetched
// and drawn where they are, scrolled and picked as they were; new code shows a note offering a reload.
interface Version { data: string; code: string }
let version: Version | null = null;
async function checkVersion() {
  let v: Version;
  try {
    const r = await fetch(`data/version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return;
    v = await r.json() as Version;
  } catch { return; }
  if (!version) { version = v; return; }
  if (v.code !== version.code) newVersionNote();
  if (v.data !== version.data && await refreshData()) version = { ...version, data: v.data };
}
function newVersionNote() {
  if (document.getElementById("new-version")) return;
  const b = document.createElement("button");
  b.type = "button"; b.id = "new-version"; b.textContent = "NEW VERSION · RELOAD";
  b.title = "DGG DVR has changed since this page opened. Reload to get it (where you are is kept)";
  b.onclick = () => location.reload();
  document.body.append(b);
}
/** The lists again, as the first load fetches them (asked to check with the server, not the browser's copy). */
async function refreshData(): Promise<boolean> {
  const get = <T,>(path: string, fallback: T): Promise<T> => fetch(path, { cache: "no-cache" }).then((r) => (r.ok ? r.json() as Promise<T> : fallback)).catch(() => fallback);
  const [rows, embeds, kick, hashes, vods] = await Promise.all([
    get<TapeRow[] | null>("data/tapes.json", null), get<EmbedRecord[]>("data/embeds.json", state.embeds),
    get<KickRecord[]>("data/kick-vods.json", state.kick), get<Record<string, string>>("data/thumbs.json", thumbs), get<VodRecord[] | null>("data/vods.json", null),
  ]);
  if (!rows?.length) return false;
  const full = new Map((vods || []).map((v) => [v.id, v])), had = new Map(state.vods.map((v) => [v.id, v]));
  state.vods = rows.map(fromRow).sort((a, b) => b.start - a.start);
  for (const v of state.vods) v.chapters = full.get(v.id)?.chapters ?? had.get(v.id)?.chapters ?? v.chapters;
  state.embeds = embeds; state.kick = kick; thumbs = hashes;
  if (films) { filmsAsked = null; await loadFilms(); }
  segsOf = new WeakMap();
  if (searchMod) void searchMod.then((m) => m.chaptersArrived(searching));
  if (!active || searching || !guide.childElementCount) unseen = true;
  else redraw();
  return true;
}

/** When the pictures asked for at once (firstPics) have come, or failed. */
const picturesShown = () => Promise.all([...guide.querySelectorAll<HTMLImageElement>('img[loading="eager"]')].map((img) =>
  img.complete ? null : new Promise((r) => { img.addEventListener("load", r, { once: true }); img.addEventListener("error", r, { once: true }); })));

/** The full list has come: its chapters go into the streams drawn already. In the list the strips
 * are coloured where they are; anything that depends on chapters (the 24 h and stream views, a
 * search or a kind picked) is drawn again, kept where it was scrolled to. */
async function withChapters(vods: VodRecord[]) {
  const byId = new Map(vods.map((v) => [v.id, v]));
  for (const v of state.vods) v.chapters = byId.get(v.id)?.chapters ?? v.chapters;
  segsOf = new WeakMap();
  if (searchMod) void searchMod.then((m) => m.chaptersArrived(searching));
  if (searching) { unseen = true; return; }
  if (!guide.childElementCount) { render(); return; }
  if (state.view === "list" && state.kind === null && !showById(state.channel)?.chapter) {
    for (const el of guide.querySelectorAll(".strip")) { const v = stripVod.get(el); if (v) el.innerHTML = stripOf(segments(v), v); }
    return;
  }
  const y = scrollY;
  render();
  while (draw.done < draw.n && document.documentElement.scrollHeight < y + innerHeight * 2) fill(draw.done + 24);
  scrollTo(0, y);
}

// From the player: the day it was at, with the segment or embed at that moment picked.
function pickAt(at: number) {
  if (!(at > 0) || state.view !== "clock") return;
  const i = state.rows.findIndex((r) => at >= r.d0! && at < r.d1!);
  if (i < 0) return;
  select(i, "center");
  const bl = blocksOf(i), x = at - state.rows[i]!.d0!;
  const inside = bl.findIndex((el) => { const b = blockOf.get(el)!; return b.x <= x && x < b.x + b.w; });
  if (bl.length) pick(inside >= 0 ? inside : nearest(bl, x));
}

// What the player writes that the overview shows: positions (Continue watching, the marks) and
// the Kick recordings opened. When they changed, the overview draws again on its return.
let stamp = "";
const savedStamp = () => { try { return `${localStorage.getItem("dvr:positions")}|${localStorage.getItem("dvr:kick-recent")}`; } catch { return ""; } };

/** The player is the view now: the overview rests, hidden. */
export function hideGuide(): void { active = false; tip.hidden = true; armed = null; }

/** The overview again, after the player (app.ts): as the address asks (a view, a moment to pick, a
 * search), drawn again only if something changed, and scrolled back to where it was (y). */
export async function showGuide(y: number): Promise<void> {
  active = true;
  await loaded;
  const q = new URLSearchParams(location.search);
  const view = q.get("view"), at = Number(q.get("at"));
  const channel = CHANNELS.includes(q.get("channel") ?? "") ? q.get("channel")! : "";
  const rank = ({ off: -1, 1: 0, 2: 1, 3: 2 } as Record<string, number>)[q.get("embeds") ?? ""];
  // A search in the address: the search page, as it was (Back from a result keeps its scroll).
  if (q.get("q")?.trim()) {
    $<HTMLInputElement>("search").value = q.get("q")!.trim();
    openSearch(q);
    scrollTo(0, y);
    return;
  }
  if (searching) { leaveSearch(); return; }
  pageTitle();
  let changed = false;
  if (isView(view) && view !== state.view) { state.view = view; state.sel = -1; changed = true; }
  if (channel !== state.channel) { state.channel = channel; changed = true; }
  if (onMovies() && q.has("find") && q.get("find") !== state.filmFind.trim()) { state.filmFind = q.get("find")!; $<HTMLInputElement>("search").value = state.filmFind; changed = true; }
  if (rank !== undefined && rank !== state.embedRank) { state.embedRank = rank; changed = true; }
  const now = savedStamp();
  if (now !== stamp) {
    stamp = now;
    state.positions = stored<Record<string, Position>>("dvr:positions", {});
    changed = true;
  }
  document.body.style.setProperty("--bar-h", $("gbar").offsetHeight + "px");
  document.body.style.setProperty("--legend-h", $("legend").offsetHeight + "px");
  if (changed || unseen) { unseen = false; render(); } else if (state.view === "list") tileWidth();
  if (at > 0 && state.view === "clock") { pickAt(at); return; }
  // Back where it was: drawn down that far first (the overview draws as it scrolls).
  while (draw.done < draw.n && document.documentElement.scrollHeight < y + innerHeight * 2) fill(draw.done + 24);
  scrollTo(0, y);
  fill(); markYear();
}
