"use strict";
// A Kick VOD in the player: Kick's recordings are HLS playlists on stream.kick.com, which any
// site may load. This plays one in a plain <video> and answers the calls app.js makes of
// YouTube's player, so chat, sync and the keys work unchanged. hls.js plays HLS where the
// browser can't on its own (Chrome, Firefox); Safari plays it natively.
// Links: watch.html?kick=<playlist>&start=<unix go-live>&title=...  (kick.user.js makes them).

const HLS_JS = "https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.17/hls.min.js";
const isKickPlaylist = (u) => /^https:\/\/stream\.kick\.com\/.+\.m3u8(\?.*)?$/.test(u || "");
// Kick's recording paths carry the go-live minute (UTC): .../2026/12/3/4/19/<recording>/media/...
function kickPathStart(u) {
  const m = /\/(20\d\d)\/(\d{1,2})\/(\d{1,2})\/(\d{1,2})\/(\d{1,2})\/[\w-]+\/media\//.exec(u || "");
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000 : null;
}
// A short id for a recording, for positions, chat sync and the address: its last path part.
const kickId = (u) => "kick-" + ((/\/([\w-]+)\/media\//.exec(u || "") || [, "video"])[1]);

function loadHls() {
  if (window.Hls) return Promise.resolve();
  return new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = HLS_JS; s.onload = ok; s.onerror = () => fail(new Error("hls.js didn't load"));
    document.head.append(s);
  });
}

class KickPlayer {
  // map: for one of Destiny's streams played from Kick's copy, the page keeps the YouTube upload's
  // times (chapters, chat, links): { inner(t) → Kick time, outer(k) → upload time, duration }.
  constructor(elementId, { src, start = 0, title = "", author = "", events = {}, map = null }) {
    this.isKick = true;
    this.map = map;
    start = map ? Math.max(0, map.inner(start)) : start;
    this.meta = { title, author };
    this.events = events;
    this.state = -1; // YouTube's numbers: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering
    const v = this.v = document.createElement("video");
    v.id = elementId; v.controls = true; v.playsInline = true; v.preload = "auto";
    v.crossOrigin = "anonymous"; // stream.kick.com allows any site, so frames can be read (screenshots)
    document.getElementById(elementId).replaceWith(v);
    const set = (s) => { this.state = s; this.events.onStateChange && this.events.onStateChange({ data: s, target: this }); };
    v.addEventListener("playing", () => set(1));
    v.addEventListener("pause", () => set(2));
    v.addEventListener("waiting", () => set(3));
    v.addEventListener("ended", () => set(0));
    v.addEventListener("ratechange", () => this.events.onPlaybackRateChange && this.events.onPlaybackRateChange({ data: v.playbackRate, target: this }));
    v.addEventListener("loadedmetadata", () => {
      if (start > 0) v.currentTime = start;
      this.events.onReady && this.events.onReady({ target: this });
    }, { once: true });
    const failed = (why) => this.events.onError && this.events.onError({ data: why, target: this });
    if (v.canPlayType("application/vnd.apple.mpegurl") && !window.MediaSource) { v.src = src; return; }
    loadHls().then(() => {
      if (!window.Hls.isSupported()) { v.src = src; return; }
      const hls = this.hls = new window.Hls({ startPosition: start || -1 });
      hls.on(window.Hls.Events.ERROR, (_, d) => { if (d.fatal) failed(`Kick: ${d.details}`); });
      // The quality picked last time (its height), or the nearest one this recording has.
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        const i = closestLevel(hls.levels, savedQuality());
        if (i >= 0) hls.loadLevel = i;
        this.events.onLevels && this.events.onLevels();
      });
      hls.on(window.Hls.Events.LEVEL_SWITCHED, () => this.events.onLevels && this.events.onLevels());
      hls.loadSource(src);
      hls.attachMedia(v);
    }).catch((e) => failed(e.message));
  }
  inner(t) { return this.map ? this.map.inner(t) : t; }
  getCurrentTime() { const k = this.v.currentTime || 0; return this.map ? this.map.outer(k) : k; }
  seekTo(s) { this.v.currentTime = Math.max(0, this.inner(s)); }
  playVideo() { this.v.play().catch(() => {}); }
  pauseVideo() { this.v.pause(); }
  getPlayerState() { return this.state; }
  getDuration() { if (this.map) return this.map.duration; return Number.isFinite(this.v.duration) ? this.v.duration : 0; }
  getPlaybackRate() { return this.v.playbackRate; }
  setPlaybackRate(r) { this.v.playbackRate = r; }
  getAvailablePlaybackRates() { return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]; }
  getVolume() { return Math.round(this.v.volume * 100); }
  setVolume(n) { this.v.volume = Math.max(0, Math.min(1, n / 100)); }
  mute() { this.v.muted = true; }
  unMute() { this.v.muted = false; }
  isMuted() { return this.v.muted; }
  getVideoData() { return this.meta; }
  // Qualities (hls.js only; Safari's own player picks for itself): [{ height, label }].
  getLevels() { return this.hls ? this.hls.levels.map((l) => ({ height: l.height, label: levelLabel(l) })) : []; }
  getLevel() { return this.hls ? this.hls.manualLevel : -1; } // -1: automatic
  playingLevel() { return this.hls ? this.hls.currentLevel : -1; }
  setLevel(i) { if (!this.hls) return; if (i < 0) this.hls.nextLevel = -1; else this.hls.currentLevel = i; }
}

// ---------- quality ----------
// Remembered in this browser as the height ("720"); none means automatic.
const QUALITY_KEY = "dvr:kick-quality";
const levelLabel = (l) => `${l.height}P${(l.frameRate || parseFloat((l.attrs || {})["FRAME-RATE"]) || 0) >= 50 ? "60" : ""}`;
function savedQuality() { try { return parseInt(localStorage.getItem(QUALITY_KEY), 10) || 0; } catch { return 0; } }
function closestLevel(levels, h) {
  if (!h) return -1;
  let best = -1;
  levels.forEach((l, i) => {
    const d = Math.abs(l.height - h), b = best < 0 ? Infinity : Math.abs(levels[best].height - h);
    if (d < b || (d === b && l.bitrate > levels[best].bitrate)) best = i;
  });
  return best;
}
// The QUALITY key on the deck: AUTO or a height, and a menu of what the recording has.
function kickQuality(player) {
  const wrap = $("quality-wrap"), key = $("quality"), menu = $("quality-menu");
  const draw = () => {
    const levels = player.getLevels(), sel = player.getLevel(), now = player.playingLevel();
    wrap.hidden = !levels.length;
    if (!levels.length) return;
    key.querySelector(".lbl").textContent = sel >= 0 && levels[sel] ? levels[sel].label : "AUTO";
    key.title = `Video quality${sel < 0 && levels[now] ? ` (automatic, playing ${levels[now].label})` : ""}`;
    menu.textContent = "";
    const h = document.createElement("p"); h.className = "h"; h.textContent = "QUALITY"; menu.append(h);
    [[-1, "AUTO"], ...levels.map((l, i) => [i, l.label]).sort((a, b) => levels[b[0]].height - levels[a[0]].height)].forEach(([i, label]) => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = label + (i < 0 && levels[now] && sel < 0 ? ` · ${levels[now].label}` : "");
      b.setAttribute("aria-pressed", i === sel);
      b.onclick = () => {
        player.setLevel(i);
        try { if (i < 0) localStorage.removeItem(QUALITY_KEY); else localStorage.setItem(QUALITY_KEY, String(levels[i].height)); } catch { /* fine */ }
        menu.hidden = true; key.setAttribute("aria-expanded", false);
        osd(i < 0 ? "QUALITY AUTO" : `QUALITY ${levels[i].label}`);
        draw();
      };
      menu.append(b);
    });
  };
  player.events.onLevels = draw;
  key.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; key.setAttribute("aria-expanded", !menu.hidden); };
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest("#quality-menu")) { menu.hidden = true; key.setAttribute("aria-expanded", false); } });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") menu.hidden = true; });
  draw();
}

// ---------- expiry and the recently opened list ----------
// Kick deletes a recording 30 days after it went live, unless the link says otherwise (&exp=).
const KICK_KEEP = 30 * 86400;
// Our own <video>: its frames can be copied, and its pieces cut into clips.
function kickTools() { $("shot").hidden = false; $("clip-wrap").hidden = false; }
function kickOpened(vod) {
  kickTools();
  if (!vod.expGiven) vod.exp = vod.start ? vod.start + KICK_KEEP : null;
  // For the overview's Continue watching: { id: { src, start, title, exp, at } }, newest 30, none expired.
  try {
    const now = Date.now(), all = JSON.parse(localStorage.getItem("dvr:kick-recent") || "{}");
    all[vod.id] = { src: vod.kick, start: vod.start || null, title: vod.title, exp: vod.exp || null, at: now };
    const keep = Object.entries(all).filter(([, r]) => r && r.src && !(r.exp && r.exp * 1000 <= now))
      .sort((a, b) => b[1].at - a[1].at).slice(0, 30);
    localStorage.setItem("dvr:kick-recent", JSON.stringify(Object.fromEntries(keep)));
  } catch { /* storage off: nothing to remember */ }
}
// ---------- Destiny's streams from Kick's copy ----------
// Kick keeps Destiny's own recordings for 30 days (data/kick-vods.json, channel "destiny"). While it
// does, a stream plays from Kick's copy, like any Kick recording here (screenshots, clips, quality,
// up to 3×), but keeps the YouTube upload's times, chapters and chat: Kick's copy runs unbroken from
// go-live, so a time in the upload is the same moment of the day there (with the upload's own
// cuts, its fixes, taken into account). SOURCE switches between the two; remembered per browser.
const SOURCE_KEY = "dvr:source";
function sourcePref() { try { return localStorage.getItem(SOURCE_KEY) || "kick"; } catch { return "kick"; } }
function destinyRecording(vod) {
  if (!vod || vod.custom || vod.kick || !vod.start || !vod.duration || !state.kickRecs) return null;
  const now = Date.now() / 1000, a = vod.start, e = vod.start + vod.duration;
  let best = null, most = 0;
  for (const r of state.kickRecs) {
    if (r[0] !== "destiny" || !(r[3] > now)) continue;
    const o = Math.min(e, r[2]) - Math.max(a, r[1]);
    if (o > most) { most = o; best = r; }
  }
  return best && most >= vod.duration / 2 ? { start: best[1], end: best[2], expires: best[3], src: best[4], title: best[5] } : null;
}
function kickMap(vod, rec) {
  return {
    inner: (t) => vod.start + t + fixAt(t) - rec.start,
    outer: (k) => { const w = rec.start + k; let t = w - vod.start; t = w - vod.start - fixAt(t); return w - vod.start - fixAt(t); },
    duration: vod.duration,
  };
}
// The SOURCE key: shown on streams Kick still has; a click switches and reloads at the same moment.
function sourceKey(rec, onKick) {
  const b = $("source");
  b.hidden = !rec;
  if (!rec) return;
  const until = kickExpiry({ exp: rec.expires }).toLowerCase();
  b.querySelector(".lbl").textContent = onKick ? "KICK" : "YOUTUBE";
  b.classList.toggle("on", onKick);
  b.title = onKick
    ? `Playing Kick's own recording of this stream (${until}): screenshots, clips, quality, up to 3×. Click: play OmniBased's YouTube upload instead`
    : `Playing OmniBased's YouTube upload. Click: play Kick's own recording (${until}), with screenshots, clips, quality and up to 3×`;
  b.onclick = () => {
    press("source");
    try { localStorage.setItem(SOURCE_KEY, onKick ? "youtube" : "kick"); } catch { /* this time only */ }
    location.href = shareUrl(state.ready ? state.player.getCurrentTime() : 0);
  };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
function kickExpiry(vod) {
  if (!vod.exp) return "";
  const p = zoneParts(vod.exp, prefZone()), day = `${p.d} ${MONTHS[p.m - 1]}`;
  return vod.exp * 1000 > Date.now() ? `KICK DELETES IT ON ${day}` : `KICK DELETED IT ON ${day}`;
}

// ---------- the embeds before and after this moment ----------
// data/embeds.json: [start, end, platform, name, rank?] (rank 0 or none: the main embed);
// data/kick-vods.json: [channel, start, end, expires, playlist, title]. An embed counts when its
// channel has a Kick recording (not this one, not expired) covering it; the keys open that
// recording at the embed's start.
let kickData = null;
function kickEmbeds(vod) {
  kickData = kickData || Promise.all(["embeds", "kick-vods"].map((n) => fetch(`data/${n}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => [])));
  kickData.then(([embeds, recs]) => {
    if (state.vod !== vod) return;
    const now = Date.now() / 1000, byChannel = new Map();
    for (const r of recs) {
      if (!(r[3] > now) || r[4] === vod.kick) continue;
      const k = String(r[0]).toLowerCase();
      if (!byChannel.has(k)) byChannel.set(k, []);
      byChannel.get(k).push(r);
    }
    const overlap = (e, r) => Math.min(e[1], r[2]) - Math.max(e[0], r[1]);
    vod.embeds = embeds.filter((e) => !e[4]).map((e) => {
      const rec = (byChannel.get(String(e[3]).toLowerCase()) || []).filter((r) => overlap(e, r) > 0)
        .sort((a, b) => overlap(e, b) - overlap(e, a))[0];
      return rec ? { e, rec } : null;
    }).filter(Boolean).sort((a, b) => a.e[0] - b.e[0]);
    embedNav = null;
    kickTick(state.ready ? state.player.getCurrentTime() || 0 : 0);
  });
}
const embedUrl = ({ e, rec }) => {
  const t = Math.max(0, Math.min(e[0] - rec[1], rec[2] - rec[1]));
  return `watch.html?kick=${encodeURIComponent(rec[4])}&start=${rec[1]}&title=${encodeURIComponent(`${e[3]}: ${rec[5]}`)}&exp=${rec[3]}&t=${linkTime(t)}`;
};
let embedNav = null; // the [previous, next] shown
function kickTick(t) {
  const vod = state.vod;
  if (!vod || !vod.kick || !vod.embeds || !vod.start) { $("emb-prev").hidden = $("emb-next").hidden = $("embed-sep").hidden = true; return; }
  const now = vod.start + t;
  let i = 0;
  while (i < vod.embeds.length && vod.embeds[i].e[0] <= now) i++;
  const pair = [vod.embeds[i - 1] || null, vod.embeds[i] || null];
  if (embedNav && embedNav[0] === pair[0] && embedNav[1] === pair[1]) return;
  embedNav = pair;
  [["emb-prev", pair[0], "Previous embed"], ["emb-next", pair[1], "Next embed"]].forEach(([id, x, what]) => {
    const b = $(id);
    b.hidden = !x;
    if (!x) return;
    b.title = `${what}: ${x.e[3]} on ${x.e[2]}, ${stamp(x.e[0])} to ${stamp(x.e[1]).slice(11)} · their Kick recording "${x.rec[5]}"`;
    b.onclick = () => { location.href = embedUrl(x); };
  });
  $("embed-sep").hidden = !pair[0] && !pair[1];
}
document.getElementById("emb-prev").innerHTML = icon("left") + "EMBED";
document.getElementById("emb-next").innerHTML = "EMBED" + icon("right");
