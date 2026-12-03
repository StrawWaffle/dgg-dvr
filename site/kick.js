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
  constructor(elementId, { src, start = 0, title = "", author = "", events = {} }) {
    this.isKick = true;
    this.meta = { title, author };
    this.events = events;
    this.state = -1; // YouTube's numbers: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering
    const v = this.v = document.createElement("video");
    v.id = elementId; v.controls = true; v.playsInline = true; v.preload = "auto";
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
      hls.loadSource(src);
      hls.attachMedia(v);
    }).catch((e) => failed(e.message));
  }
  getCurrentTime() { return this.v.currentTime || 0; }
  seekTo(s) { this.v.currentTime = Math.max(0, s); }
  playVideo() { this.v.play().catch(() => {}); }
  pauseVideo() { this.v.pause(); }
  getPlayerState() { return this.state; }
  getDuration() { return Number.isFinite(this.v.duration) ? this.v.duration : 0; }
  getPlaybackRate() { return this.v.playbackRate; }
  setPlaybackRate(r) { this.v.playbackRate = r; }
  getAvailablePlaybackRates() { return [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]; }
  getVolume() { return Math.round(this.v.volume * 100); }
  setVolume(n) { this.v.volume = Math.max(0, Math.min(1, n / 100)); }
  mute() { this.v.muted = true; }
  unMute() { this.v.muted = false; }
  isMuted() { return this.v.muted; }
  getVideoData() { return this.meta; }
}
