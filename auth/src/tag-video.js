// The stream itself on the tagging page, above the transcript: Kick's recording (hls.js, on the rows' own clock),
// or its YouTube upload once Kick has deleted it. Comes after tag-suggest.js, in the same script, and wraps what's
// before it: open, loadNow, pick, fine, sugGo, watchAt and drawLines.
const DATA = "/dgg-dvr/data/";
let vPrefs = {}; // { v: volume, m: muted, hide, q: picture height, 0 for automatic }, kept in this browser
try { vPrefs = JSON.parse(localStorage.getItem("dvr:tagvideo")) || {}; } catch {}
const vKeep = (p) => { Object.assign(vPrefs, p); try { localStorage.setItem("dvr:tagvideo", JSON.stringify(vPrefs)); } catch {} };
const vp = { kind: null, video: null, hls: null, yt: null, shift: 0, pos: 0, started: false, finding: false, opening: 0, opened: null };
const vBox = el("div", { id: "video" }), vTime = el("span", { id: "vtime" }), vNote = el("span", { className: "muted", role: "status" });
const vBtn = (text, title, onclick) => el("button", { type: "button", textContent: text, title, onclick });
const vSpeed = el("select", { title: "Speed", onchange: () => vRate() }, ...[1, 1.25, 1.5, 1.75, 2].map((x) => el("option", { value: x, textContent: x + "×" })));
vSpeed.setAttribute("aria-label", "Speed");
const vQuality = el("select", { title: "Quality", hidden: true, onchange: () => { vKeep({ q: Number(vQuality.value) }); vLevel(); } });
vQuality.setAttribute("aria-label", "Quality");
const vTools = el("span", { id: "vtools", hidden: true }, vBtn("−10 s", "Back 10 seconds (J)", () => vSeek(vNow() - 10)), vBtn("+10 s", "Forward 10 seconds (L)", () => vSeek(vNow() + 10)), vSpeed, vQuality,
  vBtn("ROW HERE", "Make a row at the time playing (R)", () => vRow()), vTime);
const vHide = vBtn("", "", () => { vKeep({ hide: !vPrefs.hide }); vShowBox(); vOpen().catch(() => {}); });
function vShowBox() { vBox.hidden = !!vPrefs.hide; vHide.textContent = vPrefs.hide ? "SHOW VIDEO" : "HIDE VIDEO"; document.querySelector(".cols").classList.toggle("withvideo", !vPrefs.hide); }
$("lines").parentElement.prepend(el("div", { id: "player" }, vBox, el("div", { id: "vbar" }, vTools, vHide, vNote)));
vShowBox();

const vNow = () => vp.kind === "kick" && vp.started ? vp.video.currentTime : vp.kind === "youtube" && vp.yt?.getCurrentTime ? vp.yt.getCurrentTime() - vp.shift : vp.pos;
const vPlaying = () => vp.kind === "kick" ? !vp.video.paused : vp.kind === "youtube" && vp.yt?.getPlayerState?.() === 1;
function vRate() { const r = Number(vSpeed.value); if (vp.video) vp.video.playbackRate = r; vp.yt?.setPlaybackRate?.(r); }
/** The quality picked, else the best there is: what's on his screen has to be readable, whatever the player's size. */
function vLevel() {
  const q = vPrefs.q ?? Infinity, all = vp.hls.levels;
  let n = -1; // automatic
  if (q) all.forEach((l, i) => { if (n < 0 || Math.abs(Math.min(q, 9999) - l.height) < Math.abs(Math.min(q, 9999) - all[n].height)) n = i; });
  vp.hls.nextLevel = n;
  vQuality.replaceChildren(...[...all].sort((a, b) => b.height - a.height).map((l) => el("option", { value: l.height, textContent: l.height + "p" })), el("option", { value: 0, textContent: "Auto" }));
  vQuality.value = n < 0 ? 0 : all[n].height; vQuality.hidden = false;
}
function vSeek(t, play = false) {
  t = Math.max(0, t); vp.pos = t;
  if (vp.kind === "kick") {
    if (!vp.started) { vp.started = true; vp.hls?.startLoad(t); }
    vp.video.currentTime = t;
    if (play) vp.video.play().catch(() => {}); // the browser may want a click on the video first
  } else if (vp.kind === "youtube" && vp.yt?.seekTo) { vp.started = true; vp.yt.seekTo(t + vp.shift, true); if (play) vp.yt.playVideo(); }
  vTick();
}
/** A moment to look at, from a little before it, so the change itself is seen. */
const vShow = (t) => vSeek(t - 3, true);
/** The same after a click on a line or a suggestion. Of a live stream only once the video is in use: the editor is likely watching it elsewhere. */
const vAlong = (t) => { if (vp.kind && (vp.started || !stream.live)) vShow(t); };
function vRow() { if (stream && vp.kind) plainPick({ t: Math.max(0, vNow()) }); }

function vClose() {
  vp.opening++; vp.hls?.destroy(); vp.video?.pause(); try { vp.yt?.destroy?.(); } catch {}
  Object.assign(vp, { kind: null, video: null, hls: null, yt: null, started: false, pos: 0 });
  vBox.replaceChildren(); vNote.textContent = vTime.textContent = ""; vTools.hidden = vQuality.hidden = true;
}
const vData = async (name) => { const r = await fetch(DATA + name); if (!r.ok) throw new Error(r.status); return r.json(); };
/** The open stream's video, found again from the start: on opening it, and when the video is shown after all. */
async function vOpen() {
  vClose();
  const mine = vp.opening, s = stream;
  if (!s || vPrefs.hide) { vRedraw(); return; }
  vp.finding = true;
  let src = live && live.kick_src;
  try {
    src ||= kickOf(s, await vData("kick-vods.json"), Date.now() / 1000);
    if (mine !== vp.opening) return;
    if (src) await vKick(src, mine); else await vYoutube(mine);
  } catch { if (mine === vp.opening) { vClose(); vNote.textContent = "The video didn't load. Reload the page to try again."; } }
  finally { vp.finding = false; }
  vRedraw();
}
/** The rows' own links and buttons, now that there is a player or none. */
function vRedraw() { if (stream && !$("rows").contains(document.activeElement)) drawTags(); }

let vLib = null;
const vScript = (src) => new Promise((done, no) => document.head.append(el("script", { src, onload: done, onerror: no })));
async function vKick(src, mine) {
  await (vLib ??= vScript(base + "/tag/hls.js").catch((e) => { vLib = null; throw e; }));
  if (mine !== vp.opening) return;
  const Hls = window.Hls, video = el("video", { controls: true, playsInline: true, preload: "metadata" });
  video.setAttribute("aria-label", "The stream");
  if (vPrefs.v !== undefined) { video.volume = vPrefs.v; video.muted = !!vPrefs.m; }
  video.onvolumechange = () => vKeep({ v: video.volume, m: video.muted });
  Object.assign(vp, { kind: "kick", video });
  vBox.replaceChildren(video); vTools.hidden = false;
  video.addEventListener("loadedmetadata", vRate);
  if (!Hls.isSupported()) { vp.started = true; video.src = src; return; } // Safari on older iPhones plays it itself
  // The playlist of a recording Kick is still writing says it's finished: without that line hls.js keeps reading it.
  const s = stream, Base = Hls.DefaultConfig.loader;
  class Growing extends Base {
    load(context, config, callbacks) {
      super.load(context, config, { ...callbacks, onSuccess: (r, ...rest) => {
        if (typeof r.data === "string" && stream?.id === s.id && stream.live) r.data = r.data.replace(/#EXT-X-ENDLIST\s*/g, "");
        callbacks.onSuccess(r, ...rest);
      } });
    }
  }
  const hls = vp.hls = new Hls({ autoStartLoad: false, maxBufferLength: 20, maxMaxBufferLength: 60, pLoader: Growing });
  // Nothing of the video is loaded until it's asked for; the play button asks too. A live stream then starts where it is now.
  video.addEventListener("play", () => { if (!vp.started) { vp.started = true; hls.startLoad(stream.live ? -1 : vp.pos); } });
  hls.on(Hls.Events.MANIFEST_PARSED, vLevel);
  let tries = 0;
  hls.on(Hls.Events.ERROR, (_, d) => {
    if (!d.fatal || mine !== vp.opening) return;
    if (d.type === Hls.ErrorTypes.MEDIA_ERROR && tries++ < 2) return hls.recoverMediaError();
    const at = vp.started ? video.currentTime || vp.pos : 0, was = vp.started; // deleted, or out of reach
    vClose();
    vYoutube(vp.opening, at, was).then(vRedraw, () => { vNote.textContent = "Kick's recording won't play."; });
  });
  hls.loadSource(src); hls.attachMedia(video);
}
let vTube = null;
async function vYoutube(mine, at = 0, play = false) {
  const list = stream.live ? [] : await vData("vods.json"); // he's on: no upload yet
  if (mine !== vp.opening) return;
  const v = uploadOf(stream, list);
  if (!v) { vNote.textContent = stream.live ? "The video shows up here once Kick's recording has started." : "There's no video of this stream: Kick's recording is gone and there's no YouTube upload of it."; return; }
  vTube ??= new Promise((done, no) => { window.onYouTubeIframeAPIReady = () => done(window.YT); vScript("https://www.youtube.com/iframe_api").catch((e) => { vTube = null; no(e); }); });
  const YT = await vTube;
  if (mine !== vp.opening) return;
  const place = el("div"); vBox.replaceChildren(place);
  Object.assign(vp, { kind: "youtube", pos: at, shift: v.shift }); vTools.hidden = false;
  vNote.textContent = "From YouTube: Kick's recording is gone.";
  vp.yt = new YT.Player(place, { videoId: v.id, width: "100%", height: "100%", playerVars: { start: Math.max(0, Math.floor(at + v.shift)), rel: 0, playsinline: 1 }, events: {
    onReady: () => { if (mine !== vp.opening) return; vRate(); if (vp.pos || play) vSeek(vp.pos, play || vp.pos !== at); },
    onError: () => { if (mine === vp.opening) vNote.textContent = "YouTube won't play this stream here."; } } });
}

// ---------- with the transcript and the rows ----------
let vLine = null;
function vTick() {
  if (!vp.kind) { vLine?.classList.remove("said"); vLine = null; return; }
  const t = vNow(); vTime.textContent = shown(t);
  let on = -1;
  if (vp.started) for (let lo = 0, hi = items.length - 1; lo <= hi;) { const m = (lo + hi) >> 1; if (items[m].t <= t + 0.05) { on = m; lo = m + 1; } else hi = m - 1; }
  while (on >= 0 && items[on].label !== undefined) on--;
  const box = $("lines"), e = on < 0 ? null : box.children[on];
  if (e === vLine) return;
  const seen = (x) => x && x.isConnected && x.offsetTop + x.offsetHeight > box.scrollTop && x.offsetTop < box.scrollTop + box.clientHeight;
  // It keeps the line in view while playing, unless somebody has scrolled away from it.
  const along = vPlaying() && seen(vLine);
  vLine?.classList.remove("said"); e?.classList.add("said"); vLine = e;
  if (along && e && (e.offsetTop < box.scrollTop + 20 || e.offsetTop + e.offsetHeight > box.scrollTop + box.clientHeight - 60)) box.scrollTop = e.offsetTop - box.clientHeight / 3;
}
setInterval(vTick, 250);
const plainDrawLines = drawLines;
drawLines = function () { plainDrawLines(); vLine?.classList.remove("said"); vLine = null; vTick(); };
const plainPick = pick;
pick = function (p) { plainPick(p); vAlong(p.t); };
const plainGo = sugGo;
sugGo = function (t) { plainGo(t); vAlong(t); };
const plainWatchAt = watchAt;
watchAt = (t) => (vp.kind ? null : plainWatchAt(t)); // the player here instead of a link elsewhere
const plainFine = fine;
fine = function (r) {
  const box = plainFine(r);
  if (vp.kind) { const b = vBtn("PLAY FROM HERE", "From a few seconds before it", () => vShow(r.t)); b.className = "play"; box.append(b); }
  return box;
};
const sugOpenStream = open;
open = async function (s) { vClose(); vp.opened = null; await sugOpenStream(s); if (stream && stream.id === s.id) { vp.opened = s.id; await vOpen(); } };
// A stream that has just begun: its recording is known a little later.
const plainLoadNow = loadNow;
loadNow = async function () { await plainLoadNow(); if (stream && vp.opened === stream.id && !vp.kind && !vp.finding && !vPrefs.hide && live && live.kick_src) await vOpen(); };
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !vp.kind || e.target.closest?.("input, select, textarea, video")) return;
  const k = e.key.toLowerCase();
  if (k === "j") vSeek(vNow() - 10); else if (k === "l") vSeek(vNow() + 10); else if (k === "r") { if (!e.repeat) vRow(); }
  else if (k === "k") { if (vp.kind === "kick") vp.video.paused ? vp.video.play().catch(() => {}) : vp.video.pause(); else vPlaying() ? vp.yt.pauseVideo() : vp.yt?.playVideo?.(); } else return;
  e.preventDefault();
});
