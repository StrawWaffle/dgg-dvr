// A Kick VOD in the player: Kick's recordings are HLS playlists on stream.kick.com, which any
// site may load. This plays one in a plain <video> and answers the calls the page makes of
// YouTube's player, so chat, sync and the keys work unchanged. hls.js plays HLS where the
// browser can't on its own (Chrome, Firefox); Safari plays it natively.
// Links: watch.html?kick=<playlist>&start=<unix go-live>&title=...  (ui/paste.ts makes them from a pasted kick.com link; the old kick.user.js still does too).
import type Hls from "hls.js";
import type { Level } from "hls.js";
import type { DestinyRecording, EmbedRecord, KickRecord, Vod } from "../lib/types";
import { gapsBefore, type KickMap } from "../lib/sync";
import { kickWatchUrl } from "../lib/links";
import { prefZone, stamp, zoneParts } from "../lib/zones";
import { $, closeOnOutside, store, stored, unstore } from "../ui/dom";
import { go } from "../ui/nav";
import type { Player, PlayerEvents } from "./state";
import { now, state } from "./state";
import { osd, press } from "./deck";
import { open } from "./main";

// hls.js unpacks Kick's video pieces in a worker of its own, off the page's thread; its ES build
// can't make that worker by itself, so the file is named (served from _astro/ like the rest).
import hlsWorker from "hls.js/dist/hls.worker.js?url";

let hlsModule: Promise<typeof Hls> | null = null;
/** hls.js, from this site (its own chunk), loaded once. */
export function loadHls(): Promise<typeof Hls> {
  hlsModule ??= import("hls.js").then((m) => m.default).catch((e) => { hlsModule = null; throw e; });
  return hlsModule;
}

export interface KickEvents extends PlayerEvents { onLevels?: () => void }

/** hls.js's playlist loader, minus #EXT-X-ENDLIST: a recording still being written plays as live. */
function growingPlaylists(H: typeof Hls) {
  const Base = H.DefaultConfig.loader as unknown as new (config: unknown) => { load(context: unknown, config: unknown, callbacks: { onSuccess: (...a: unknown[]) => void }): void };
  return class extends Base {
    load(context: unknown, config: unknown, callbacks: { onSuccess: (...a: unknown[]) => void }) {
      const ok = callbacks.onSuccess;
      super.load(context, config, { ...callbacks, onSuccess: (res: unknown, ...rest: unknown[]) => {
        const r = res as { data?: unknown };
        if (typeof r.data === "string") r.data = r.data.replace(/#EXT-X-ENDLIST\s*/g, "");
        ok(res, ...rest);
      } });
    }
  } as unknown as typeof H.DefaultConfig.pLoader;
}

/** hls.js's buffers without the picture. Kick has no sound-only version, so its smallest is fetched and
 * only the sound handed to the browser: that plays as audio, which phones let run with the screen off. */
function soundOnly(H: typeof Hls) {
  type Part = { type: string; frag?: { elementaryStreams: { video: unknown } } };
  const Base = H.DefaultConfig.bufferController as unknown as new (...a: unknown[]) => {
    onBufferCodecs(e: unknown, d: never): void; onBufferAppending(e: unknown, d: never): void; onFragParsed(e: unknown, d: never): void };
  return class extends Base {
    override onBufferCodecs(e: unknown, d: never) { const { video: _, ...sound } = d as { video?: unknown }; super.onBufferCodecs(e, sound as never); }
    override onBufferAppending(e: unknown, d: never) { if ((d as Part).type !== "video") super.onBufferAppending(e, d); }
    override onFragParsed(e: unknown, d: never) { const f = (d as Part).frag; if (f) f.elementaryStreams.video = null; super.onFragParsed(e, d); }
  } as unknown as typeof H.DefaultConfig.bufferController;
}
/** AUDIO ONLY, kept from tape to tape until the page goes. */
let quiet = false;

export class KickPlayer implements Player {
  readonly isKick = true;
  readonly v: HTMLVideoElement;
  hls: Hls | null = null;
  events: KickEvents;
  private state = -1; // YouTube's numbers: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering
  private meta: { title: string; author: string };
  private map: KickMap | null;

  // map: for one of Destiny's streams played from Kick's copy, the page keeps the YouTube upload's
  // times (chapters, chat, links): { at(t) → part and its time, outer(k, part) → upload time, duration }.
  // parts: that copy's recordings in order, where Kick saved the stream in pieces (the upload joins
  // them): one ending goes on to the next, and a seek goes to the one with that moment.
  // poster: a picture of the stream to show until its first frame (Destiny's: the YouTube upload's).
  // live: a recording Kick is still writing. Its playlist says it's finished (#EXT-X-ENDLIST) even
  // while it grows, so that line is taken out and hls.js reloads it every few seconds.
  private parts: string[];
  private part = 0;
  private live: boolean;
  private readied = false;
  constructor(elementId: string, { src, start = 0, title = "", author = "", events = {}, map = null, parts, poster, live = false }:
    { src: string; start?: number; title?: string; author?: string; events?: KickEvents; map?: KickMap | null; parts?: string[] | undefined; poster?: string | undefined; live?: boolean }) {
    this.map = map;
    this.parts = parts?.length ? parts : [src];
    this.live = live;
    const first = map ? map.at(Math.max(0, start)) : { i: 0, k: start };
    this.meta = { title, author };
    this.events = events;
    const v = this.v = document.createElement("video");
    v.id = elementId; v.controls = true; v.playsInline = true; v.preload = "auto";
    v.crossOrigin = "anonymous"; // stream.kick.com allows any site, so frames can be read (screenshots)
    if (poster) v.poster = poster;
    document.getElementById(elementId)!.replaceWith(v);
    const set = (s: number) => { this.state = s; this.events.onStateChange?.({ data: s, target: this }); };
    v.addEventListener("playing", () => set(1));
    v.addEventListener("pause", () => { if (!this.switching) set(2); });
    v.addEventListener("waiting", () => set(3));
    v.addEventListener("ended", () => {
      if (this.part < this.parts.length - 1) { this.load(this.part + 1, 0, true); return; } // on to Kick's next recording
      if (!live) set(0); // a live recording's end is only where it had got to
    });
    v.addEventListener("ratechange", () => { if (!this.switching) this.events.onPlaybackRateChange?.({ data: v.playbackRate, target: this }); });
    this.load(first.i, first.k, false);
  }
  /** Set while one recording is swapped for the next: the pause and speed reset that come with it aren't the viewer's. */
  private switching = false;
  /** What holds until the next has loaded, when the <video> itself says 0: where it goes, its length, speed, and whether it plays. */
  private swap = { k: 0, duration: 0, rate: 1, play: false };
  /** Only the sound is playing. */
  get sound() { return quiet && !!this.hls; }
  setSound(on: boolean) {
    if (on === quiet || !this.hls) return;
    quiet = on;
    if (on && document.pictureInPictureElement === this.v) void document.exitPictureInPicture();
    this.load(this.part, this.switching ? this.swap.k : this.v.currentTime || 0, this.switching ? this.swap.play : !this.v.paused);
  }
  /** Plays part i of the recording from its time k (in it), going on playing if `play`. */
  private load(i: number, k: number, play: boolean) {
    const v = this.v, src = this.parts[i]!, live = this.live, again = this.readied;
    this.part = i;
    if (again) { this.swap = { k: Math.max(0, k), duration: this.getDuration(), rate: this.getPlaybackRate(), play }; this.switching = true; }
    this.hls?.destroy(); this.hls = null;
    v.addEventListener("loadedmetadata", () => {
      const s = this.swap, to = again ? s.k : k;
      if (again && !this.switching) return; // two swaps in a row: done already
      if (to > 0) v.currentTime = to;
      if (again) { v.playbackRate = s.rate; this.switching = false; if (s.play) v.play().catch(() => {}); }
      if (!this.readied) { this.readied = true; this.events.onReady?.({ target: this }); }
    }, { once: true });
    const failed = (why: string) => this.events.onError?.({ data: why, target: this });
    // Safari's own HLS player, where there's no MediaSource (iPhones): it reads #EXT-X-ENDLIST as the
    // end, so a live recording stops where it was when it loaded; at that end it loads the
    // playlist again and goes on from there.
    const native = () => {
      v.src = src;
      if (!live) return;
      v.addEventListener("ended", () => {
        const at = v.currentTime, rate = v.playbackRate;
        v.src = `${src}${src.includes("?") ? "&" : "?"}r=${Date.now()}`;
        v.addEventListener("loadedmetadata", () => { v.currentTime = at; v.playbackRate = rate; v.play().catch(() => {}); }, { once: true });
      });
    };
    // A live recording goes through hls.js wherever it runs (on iPhones with iOS 17.1+ too, by
    // Apple's ManagedMediaSource), so it keeps growing; a finished one plays natively there (AirPlay).
    if (!live && v.canPlayType("application/vnd.apple.mpegurl") && !window.MediaSource) { native(); return; }
    loadHls().then((H) => {
      if (this.part !== i) return; // another part was asked for meanwhile
      if (!H.isSupported()) { native(); return; }
      // Automatic quality goes no higher than the player is big (a phone, the miniplayer), and it
      // reads at most a minute ahead: by default hls.js fills up to 60 MB, paused or not.
      const hls = this.hls = new H({
        // A live recording opens where asked, from 0 (hls.js would otherwise start at its live edge).
        startPosition: live ? Math.max(0, k) : k || -1, workerPath: hlsWorker, capLevelToPlayerSize: true,
        maxBufferLength: 30, maxMaxBufferLength: 60, maxBufferSize: 20e6,
        ...(live ? { pLoader: growingPlaylists(H) } : {}),
        ...(quiet ? { bufferController: soundOnly(H) } : {}),
      });
      hls.on(H.Events.ERROR, (_, d) => { if (d.fatal) failed(`Kick: ${d.details}`); });
      // The quality picked last time (its height), or the nearest one this recording has.
      hls.on(H.Events.MANIFEST_PARSED, () => {
        const q = quiet ? closestLevel(hls.levels, 1) : closestLevel(hls.levels, savedQuality());
        if (q >= 0) hls.loadLevel = q;
        this.events.onLevels?.();
      });
      hls.on(H.Events.LEVEL_SWITCHED, () => this.events.onLevels?.());
      hls.loadSource(src);
      hls.attachMedia(v);
    }).catch(() => failed("hls.js didn't load"));
  }
  /** A time in the page's terms as the playing recording's own. */
  inner(t: number) { return this.map ? this.map.at(t).k : t; }
  /** Which of Kick's recordings (parts) a time in the page's terms is in; and the one playing. */
  partAt(t: number) { return this.map ? this.map.at(t).i : 0; }
  get playingPart() { return this.part; }
  get partCount() { return this.parts.length; }
  getCurrentTime() { const k = this.switching ? this.swap.k : this.v.currentTime || 0; return this.map ? this.map.outer(k, this.part) : k; }
  seekTo(s: number) {
    if (this.switching && (!this.map || this.map.at(Math.max(0, s)).i === this.part)) { this.swap.k = this.inner(Math.max(0, s)); return; } // once it has loaded
    if (!this.map) { this.v.currentTime = Math.max(0, s); return; }
    const { i, k } = this.map.at(Math.max(0, s));
    if (i !== this.part) this.load(i, k, this.switching ? this.swap.play : !this.v.paused);
    else this.v.currentTime = k;
  }
  playVideo() { if (this.switching) this.swap.play = true; else this.v.play().catch(() => {}); }
  pauseVideo() {
    if (this.switching) { this.swap.play = false; this.state = 2; this.events.onStateChange?.({ data: 2, target: this }); }
    this.v.pause();
  }
  getPlayerState() { return this.state; }
  getDuration() { if (this.map) return this.map.duration; if (this.switching) return this.swap.duration; return Number.isFinite(this.v.duration) ? this.v.duration : 0; }
  getPlaybackRate() { return this.switching ? this.swap.rate : this.v.playbackRate; }
  setPlaybackRate(r: number) { if (this.switching) this.swap.rate = r; this.v.playbackRate = r; }
  getAvailablePlaybackRates() { return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]; }
  getVolume() { return Math.round(this.v.volume * 100); }
  setVolume(n: number) { this.v.volume = Math.max(0, Math.min(1, n / 100)); }
  mute() { this.v.muted = true; }
  unMute() { this.v.muted = false; }
  isMuted() { return this.v.muted; }
  getVideoData() { return this.meta; }
  // Qualities (hls.js only; Safari's own player picks for itself): [{ height, label }].
  getLevels() { return this.hls ? this.hls.levels.map((l) => ({ height: l.height, label: levelLabel(l) })) : []; }
  getLevel() { return this.hls ? this.hls.manualLevel : -1; } // -1: automatic
  playingLevel() { return this.hls ? this.hls.currentLevel : -1; }
  setLevel(i: number) { if (!this.hls) return; if (i < 0) this.hls.nextLevel = -1; else this.hls.currentLevel = i; }
  /** Stops it for good and puts a plain #player back where the <video> was. */
  destroy() {
    this.events = {};
    this.hls?.destroy(); this.hls = null;
    this.v.pause(); this.v.removeAttribute("src"); this.v.load(); // lets go of the stream
    const d = document.createElement("div");
    d.id = this.v.id;
    this.v.replaceWith(d);
  }
}

/** The player as a Kick recording, when it is one. */
export const kickPlayer = () => (state.player && state.player.isKick ? (state.player as KickPlayer) : null);

// ---------- quality ----------
// Remembered in this browser as the height ("720"); none means automatic.
const QUALITY_KEY = "dvr:kick-quality";
export const levelLabel = (l: Level) => `${l.height}P${(l.frameRate || parseFloat(l.attrs?.["FRAME-RATE"] ?? "") || 0) >= 50 ? "60" : ""}`;
function savedQuality() { try { return parseInt(localStorage.getItem(QUALITY_KEY) ?? "", 10) || 0; } catch { return 0; } }
function closestLevel(levels: Level[], h: number) {
  if (!h) return -1;
  let best = -1;
  levels.forEach((l, i) => {
    const d = Math.abs(l.height - h), b = best < 0 ? Infinity : Math.abs(levels[best]!.height - h);
    if (d < b || (d === b && l.bitrate > levels[best]!.bitrate)) best = i;
  });
  return best;
}
// The QUALITY key on the deck: AUTO or a height, and a menu of what the recording has.
let qualityPlayer: KickPlayer | null = null;
export function kickQuality(player: KickPlayer): void {
  qualityPlayer = player;
  player.events.onLevels = drawQuality;
  drawQuality();
}
function drawQuality() {
  const player = qualityPlayer;
  if (!player) return;
  const wrap = $("quality-wrap"), key = $("quality"), menu = $("quality-menu");
  const levels = player.getLevels(), sound = player.sound, sel = sound ? -2 : player.getLevel(), on = player.playingLevel();
  if (!levels.length) return; // loading
  wrap.hidden = false;
  $("audio-face").hidden = !sound;
  key.querySelector(".lbl")!.textContent = sound ? "AUDIO" : sel >= 0 && levels[sel] ? levels[sel].label : "AUTO";
  key.title = sound ? "Only the sound is playing. Click for the picture" : `Video quality${sel < 0 && levels[on] ? ` (automatic, playing ${levels[on].label})` : ""}`;
  menu.textContent = "";
  const h = document.createElement("p"); h.className = "h"; h.textContent = "QUALITY"; menu.append(h);
  const rows: [number, string][] = [[-1, "AUTO"], ...levels.map((l, i) => [i, l.label] as [number, string]).sort((a, b) => levels[b[0]]!.height - levels[a[0]]!.height), [-2, "AUDIO ONLY"]];
  for (const [i, label] of rows) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label + (i === -1 && levels[on] && sel === -1 ? ` · ${levels[on].label}` : "");
    b.setAttribute("aria-pressed", String(i === sel));
    b.onclick = () => {
      menu.hidden = true; key.setAttribute("aria-expanded", "false");
      if (i === -2) { player.setSound(true); osd("AUDIO ONLY"); drawQuality(); return; }
      if (sound) { // its picture again, at this quality once it's loaded
        if (i < 0) unstore(QUALITY_KEY); else store(QUALITY_KEY, String(levels[i]!.height));
        showPicture();
        return;
      }
      player.setLevel(i);
      if (i < 0) unstore(QUALITY_KEY); else store(QUALITY_KEY, String(levels[i]!.height));
      osd(i < 0 ? "QUALITY AUTO" : `QUALITY ${levels[i]!.label}`);
      drawQuality();
    };
    menu.append(b);
  }
}

/** From AUDIO ONLY back to the video. */
function showPicture() { kickPlayer()?.setSound(false); osd("VIDEO ON"); drawQuality(); }

// ---------- picture in picture ----------
// The browser's own small window over everything, for a Kick recording; YouTube's frame can't be told to.
// iPhones and iPads have Safari's older way of asking for it.
type ApplePip = HTMLVideoElement & { webkitSupportsPresentationMode?: (m: string) => boolean; webkitSetPresentationMode?: (m: string) => void; webkitPresentationMode?: string };
export const canPip = (): boolean => !!document.pictureInPictureEnabled || !!(document.createElement("video") as ApplePip).webkitSupportsPresentationMode?.("picture-in-picture");
export async function pip(): Promise<void> {
  const p = kickPlayer(), v = p?.v as ApplePip | undefined;
  if (!p || !v || !canPip()) return;
  if (p.sound) { osd("AUDIO ONLY: NO PICTURE"); return; }
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (document.pictureInPictureEnabled) await v.requestPictureInPicture();
    else v.webkitSetPresentationMode?.(v.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture");
  } catch { osd("NO PICTURE YET"); }
}

// ---------- expiry and the recently opened list ----------
// Kick deletes a recording 30 days after it went live, unless the link says otherwise (&exp=).
const KICK_KEEP = 30 * 86400;
// Our own <video>: its frames can be copied, and its pieces cut into clips.
export function kickTools(): void { $("shot").hidden = false; $("pip").hidden = !canPip(); $("clip-wrap").hidden = false; }
/** YouTube's player again: no frames, clips or quality. */
export function noKickTools(): void {
  $("shot").hidden = $("pip").hidden = $("audio-face").hidden = $("clip-wrap").hidden = $("quality-wrap").hidden = $("quality-menu").hidden = true;
  qualityPlayer = null;
}
export interface RecentKick { src: string; start: number | null; title: string; exp: number | null; at: number }
export function kickOpened(v: Vod): void {
  kickTools();
  if (!v.expGiven) v.exp = v.start ? v.start + KICK_KEEP : null;
  // For the overview's Continue watching: { id: { src, start, title, exp, at } }, newest 30, none expired.
  const t = Date.now(), all = stored<Record<string, RecentKick>>("dvr:kick-recent", {});
  all[v.id] = { src: v.kick!, start: v.start || null, title: v.title, exp: v.exp || null, at: t };
  const keep = Object.entries(all).filter(([, r]) => r && r.src && !(r.exp && r.exp * 1000 <= t))
    .sort((a, b) => b[1].at - a[1].at).slice(0, 30);
  store("dvr:kick-recent", Object.fromEntries(keep));
}

// ---------- Destiny's streams from Kick's copy ----------
// Kick keeps Destiny's own recordings for 30 days (data/kick-vods.json, channel "destiny"). While it
// does, a stream plays from Kick's copy, like any Kick recording here (screenshots, clips, quality,
// up to 3×), but keeps the YouTube upload's times, chapters and chat: Kick's copy runs unbroken from
// go-live, so a time in the upload is the same moment of the day there (with the upload's own
// cuts, its fixes, taken into account). SOURCE switches between the two; remembered per browser.
const SOURCE_KEY = "dvr:source";
export function sourcePref(): string { try { return localStorage.getItem(SOURCE_KEY) || "kick"; } catch { return "kick"; } }
export function destinyRecording(v: Vod | undefined): DestinyRecording | null {
  if (!v || v.custom || v.kick || !v.start || !v.duration || !state.kickRecs.length) return null;
  const t = Date.now() / 1000, a = v.start, e = v.start + v.duration + gapsBefore(v.joins, v.duration);
  const mine = state.kickRecs.filter((r) => r[0] === "destiny" && r[3] > t);
  if (v.joins?.length) {
    // Kick's recordings of a stream it saved in pieces: all those inside the stream, in order.
    const parts = mine.filter((r) => r[1] >= a - 60 && r[2] <= e + 60).sort((x, y) => x[1] - y[1]);
    if (parts.length === v.joins.length + 1) return recording(parts);
  }
  let best: KickRecord | null = null, most = 0;
  for (const r of mine) {
    const o = Math.min(e, r[2]) - Math.max(a, r[1]);
    if (o > most) { most = o; best = r; }
  }
  return best && most >= v.duration / 2 ? recording([best]) : null;
}
function recording(rs: KickRecord[]): DestinyRecording {
  const r = rs[0]!;
  return { start: r[1], end: r[2], expires: Math.min(...rs.map((x) => x[3])), src: r[4], title: r[5],
    parts: rs.map((x) => ({ start: x[1], end: x[2], src: x[4] })) };
}
// The SOURCE key: shown on streams Kick still has; a click switches and opens it again at the same moment.
export function sourceKey(rec: DestinyRecording | null, onKick: boolean): void {
  const b = $("source");
  b.hidden = !rec;
  if (!rec) return;
  const until = kickExpiry(rec.expires).toLowerCase();
  b.querySelector(".lbl")!.textContent = onKick ? "KICK" : "YOUTUBE";
  b.classList.toggle("on", onKick);
  b.title = onKick
    ? `Playing Kick's own recording of this stream (${until}): screenshots, clips, quality, up to 3×. Click: play OmniBased's YouTube upload instead`
    : `Playing OmniBased's YouTube upload. Click: play Kick's own recording (${until}), with screenshots, clips, quality and up to 3×`;
  b.onclick = () => {
    press("source");
    store(SOURCE_KEY, onKick ? "youtube" : "kick");
    void open(state.vod!.id, now(), null);
  };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
export function kickExpiry(exp: number | null | undefined): string {
  if (!exp) return "";
  const p = zoneParts(exp, prefZone()), day = `${p.d} ${MONTHS[p.m - 1]}`;
  return exp * 1000 > Date.now() ? `KICK DELETES IT ON ${day}` : `KICK DELETED IT ON ${day}`;
}

// ---------- the embeds before and after this moment ----------
// data/embeds.json: [start, end, platform, name, rank?] (rank 0 or none: the main embed);
// data/kick-vods.json: [channel, start, end, expires, playlist, title]. An embed counts when its
// channel has a Kick recording (not this one, not expired) covering it; the keys open that
// recording at the embed's start.
let embedsData: Promise<[EmbedRecord[], KickRecord[]]> | null = null;
export function kickEmbeds(v: Vod): void {
  const get = <T>(n: string) => fetch(`data/${n}.json`).then((r) => (r.ok ? r.json() as Promise<T[]> : [])).catch(() => [] as T[]);
  embedsData ??= Promise.all([get<EmbedRecord>("embeds"), get<KickRecord>("kick-vods")]);
  embedsData.then(([embeds, recs]) => {
    if (state.vod !== v) return;
    const t = Date.now() / 1000, byChannel = new Map<string, KickRecord[]>();
    for (const r of recs) {
      if (!(r[3] > t) || r[4] === v.kick) continue;
      const k = String(r[0]).toLowerCase();
      if (!byChannel.has(k)) byChannel.set(k, []);
      byChannel.get(k)!.push(r);
    }
    const overlap = (e: EmbedRecord, r: KickRecord) => Math.min(e[1], r[2]) - Math.max(e[0], r[1]);
    v.embeds = embeds.filter((e) => !e[4]).flatMap((e) => {
      const rec = (byChannel.get(String(e[3]).toLowerCase()) || []).filter((r) => overlap(e, r) > 0)
        .sort((a, b) => overlap(e, b) - overlap(e, a))[0];
      return rec ? [{ e, rec }] : [];
    }).sort((a, b) => a.e[0] - b.e[0]);
    embedNav = null;
    kickTick(now());
  });
}
const embedUrl = ({ e, rec }: { e: EmbedRecord; rec: KickRecord }) =>
  kickWatchUrl({ src: rec[4], start: rec[1], title: `${e[3]}: ${rec[5]}`, exp: rec[3] }, Math.max(0, Math.min(e[0] - rec[1], rec[2] - rec[1])));
let embedNav: [unknown, unknown] | null = null; // the [previous, next] shown
export function kickTick(t: number): void {
  const v = state.vod;
  if (!v || !v.kick || !v.embeds || !v.start) { $("emb-prev").hidden = $("emb-next").hidden = $("embed-sep").hidden = true; return; }
  const at = v.start + t;
  let i = 0;
  while (i < v.embeds.length && v.embeds[i]!.e[0] <= at) i++;
  const pair = [v.embeds[i - 1] || null, v.embeds[i] || null] as const;
  if (embedNav && embedNav[0] === pair[0] && embedNav[1] === pair[1]) return;
  embedNav = [pair[0], pair[1]];
  for (const [id, x, what] of [["emb-prev", pair[0], "Previous embed"], ["emb-next", pair[1], "Next embed"]] as const) {
    const b = $(id);
    b.hidden = !x;
    if (!x) continue;
    b.title = `${what}: ${x.e[3]} on ${x.e[2]}, ${stamp(x.e[0])} to ${stamp(x.e[1]).slice(11)} · their Kick recording "${x.rec[5]}"`;
    b.onclick = () => go(embedUrl(x));
  }
  $("embed-sep").hidden = !pair[0] && !pair[1];
}

export function initKick(): void {
  const key = $("quality"), menu = $("quality-menu");
  key.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; key.setAttribute("aria-expanded", String(!menu.hidden)); };
  $("pip").onclick = () => void pip();
  $("pip").classList.toggle("none", !canPip());
  $("audio-off").onclick = showPicture;
  closeOnOutside(menu, "#quality-menu", () => key.setAttribute("aria-expanded", "false"));
}
