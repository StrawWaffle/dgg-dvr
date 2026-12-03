"use strict";
// The clip maker (Kick recordings only: they play in our own <video>, and their pieces on
// stream.kick.com may be read by any site). Mark IN and OUT, pick a quality: the page fetches just
// the 12.5 s pieces (.ts) that cover the part, and Mediabunny cuts them into an MP4 in a worker.
// Then save it, or upload it to femboy.beauty or Litterbox (catbox.moe's temporary host), both of
// which take uploads from any site, and copy the link. Nothing goes anywhere unless asked.
//
// Mediabunny (MPL-2.0, Vanilagy and contributors) is loaded unchanged from jsDelivr the first time
// a clip is made, pinned by SHA-256 (the same file Glorp's userscript uses). A copy cut starts at
// the key frame at or before IN (Kick's are a few seconds apart) and ends at OUT; an exact cut encodes
// the picture again so it starts exactly at IN (the default for clips up to a minute).
// Uses app.js's state, $, press, osd, flash, fmt; display.js's icon(); link.js's zoneParts/prefZone.

const MEDIABUNNY = ["https://cdn.jsdelivr.net/npm/mediabunny@1.66.0/dist/bundles/mediabunny.min.cjs", "515308bfb924787acc9247f3f9da759ec78cce93b67a5037ed08f9ae46849ea1"];
const CLIP_MAX = 10 * 60; // seconds; longer clips get too big to hold in memory
const EXACT_AUTO = 60; // clips this long or shorter are cut exactly unless unticked
const HOSTS = {
  femboy: { label: "femboy.beauty", max: 50 * 1048576, terms: "https://femboy.beauty/terms", keep: "kept on femboy.beauty (you get a delete link)" },
  litterbox: { label: "Litterbox (catbox.moe)", max: 1024 * 1048576, terms: "https://catbox.moe/legal.php", keep: "deleted after the time picked" },
};
const LITTER_TIMES = [["1h", "1 HOUR"], ["12h", "12 HOURS"], ["24h", "1 DAY"], ["72h", "3 DAYS"]];
const clipPrefs = (() => { try { return JSON.parse(localStorage.getItem("dvr:clip") || "{}"); } catch { return {}; } })();
const saveClipPrefs = () => { try { localStorage.setItem("dvr:clip", JSON.stringify(clipPrefs)); } catch { /* fine */ } };

const sizeText = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
// "1:02:03" or "2:03" (and back, from what was typed: "1:02:03", "62:03", "3723").
const hms = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? `${h}:${String(m).padStart(2, "0")}` : `${m}`) + `:${String(x).padStart(2, "0")}`; };
function readHms(text) {
  const parts = String(text).trim().split(":").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((t, n) => t * 60 + n, 0);
}

// ---------- the worker ----------
let mbCode = null;
async function mediabunny() {
  if (!mbCode) {
    mbCode = (async () => {
      const r = await fetch(MEDIABUNNY[0]);
      if (!r.ok) throw new Error("the video tools didn't download");
      const buf = await r.arrayBuffer();
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (hash !== MEDIABUNNY[1]) throw new Error("the video tools didn't match their checksum");
      return new TextDecoder().decode(buf);
    })().catch((e) => { mbCode = null; throw e; });
  }
  return mbCode;
}
// Runs in the worker, after Mediabunny: cuts { file, start, end, exact } (seconds from the file's start).
function clipWorker() {
  const M = Mediabunny;
  self.onmessage = async (e) => {
    const m = e.data;
    try {
      const input = new M.Input({ source: new M.BlobSource(m.file), formats: M.ALL_FORMATS });
      const v = await input.getPrimaryVideoTrack();
      if (!v) throw new Error("no picture in it");
      const first = await v.getFirstTimestamp();
      let start = first + m.start;
      const end = first + m.end;
      if (!m.exact) { // the key frame at or before IN, so nothing marked is left out
        const sink = new M.EncodedPacketSink(v);
        let p = await sink.getKeyPacket(start, { metadataOnly: true });
        if (!p) p = await sink.getFirstPacket({ metadataOnly: true });
        start = p ? p.timestamp : first;
      }
      const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: "in-memory" }), target: new M.BufferTarget() });
      let video = {};
      if (m.exact) {
        const codec = await M.getFirstEncodableVideoCodec(["avc", "vp9", "av1"], { width: v.displayWidth, height: v.displayHeight, quality: M.QUALITY_HIGH });
        if (!codec) throw new Error("this browser can't encode video; untick EXACT to cut at a key frame");
        video = { codec, quality: M.QUALITY_HIGH, forceTranscode: true };
      }
      const c = await M.Conversion.init({
        input, output, tracks: "primary", trim: { start, end }, video,
        ...(m.exact ? {} : { copy: { mode: "forced", boundaryPolicy: "shrink", shiftTolerance: Infinity } }),
      });
      if (!c.isValid || c.discardedTracks.length) throw new Error(m.exact ? "this browser can't convert it; untick EXACT" : "it can't be cut without encoding it again; tick EXACT");
      c.onProgress = (p) => self.postMessage({ progress: p });
      await c.execute();
      const bytes = output.target.buffer;
      self.postMessage({ bytes, from: start - first }, [bytes]);
    } catch (err) {
      self.postMessage({ error: String((err && err.message) || err) });
    }
  };
}
async function cut(file, start, end, exact, progress) {
  const code = await mediabunny();
  const url = URL.createObjectURL(new Blob([code, `\n;(${clipWorker.toString()})();\n`], { type: "text/javascript" }));
  const w = new Worker(url);
  try {
    return await new Promise((ok, fail) => {
      w.onerror = (e) => { e.preventDefault?.(); fail(new Error("the video tools stopped" + (e.message ? `: ${e.message}` : ""))); };
      w.onmessage = (e) => {
        const r = e.data;
        if (typeof r.progress === "number") progress(r.progress);
        else if (r.error) fail(new Error(r.error));
        else ok(r);
      };
      w.postMessage({ file, start, end, exact });
    });
  } finally { w.terminate(); URL.revokeObjectURL(url); }
}

// ---------- the pieces ----------
// The quality's playlist: [{ start, dur, url }], times from the recording's start.
async function pieces(levelUrl) {
  const r = await fetch(levelUrl);
  if (!r.ok) throw new Error(`Kick didn't give the playlist (${r.status})`);
  const out = [];
  let t = 0, dur = null;
  for (const line of (await r.text()).split(/\r?\n/)) {
    const inf = /^#EXTINF:([\d.]+)/.exec(line);
    if (inf) { dur = parseFloat(inf[1]); continue; }
    if (!line || line.startsWith("#") || dur === null) continue;
    out.push({ start: t, dur, url: new URL(line, levelUrl).toString() });
    t += dur; dur = null;
  }
  return out;
}
async function fetchPart(list, signal, progress) {
  const blobs = [];
  for (let i = 0; i < list.length; i++) {
    const r = await fetch(list[i].url, { signal });
    if (!r.ok) throw new Error(`Kick didn't give piece ${i + 1} (${r.status})`);
    blobs.push(await r.blob());
    progress(i + 1, list.length);
  }
  return new Blob(blobs, { type: "video/mp2t" });
}

// ---------- uploading ----------
async function upload(blob, name, host) {
  const form = new FormData();
  let url, read;
  if (host === "femboy") {
    url = "https://femboy.beauty/api/upload";
    form.append("file", blob, name);
    read = (text) => { const j = JSON.parse(text); return { link: j && j.link, del: j && typeof j.delete === "string" ? j.delete : null }; };
  } else {
    url = "https://litterbox.catbox.moe/resources/internals/api.php";
    form.append("reqtype", "fileupload");
    form.append("time", clipPrefs.litter || "1h");
    form.append("fileToUpload", blob, name);
    read = (text) => ({ link: text.trim(), del: null });
  }
  const own = { femboy: /^https:\/\/femboy\.beauty\/[\w.-]+$/, litterbox: /^https:\/\/litter\.catbox\.moe\/[\w.-]+$/ }[host];
  let r;
  try { r = await fetch(url, { method: "POST", body: form, credentials: "omit" }); } catch { throw new Error(`Couldn't reach ${HOSTS[host].label}.`); }
  let got = null;
  try { got = r.ok ? read(await r.text()) : null; } catch { got = null; }
  if (!got || !got.link || !own.test(got.link)) throw new Error(`${HOSTS[host].label} didn't take it (${r.status}).`);
  if (got.del && !/^https:\/\/femboy\.beauty\/delete\?[\w-]+$/.test(got.del)) got.del = null;
  return got;
}

// ---------- the panel ----------
const clip = { a: 0, b: 0, busy: null, result: null, url: null };
const panel = $("clip-panel"), key = $("clip-key");
key.innerHTML = icon("scissors");
function clipName() {
  const at = state.vod.start ? state.vod.start + clip.a : null;
  const who = ((state.vod.title || "").split(": ")[0] || "kick").replace(/[^\w-]+/g, "_").slice(0, 40);
  if (!at) return `${who}-${hms(clip.a).replace(/:/g, "")}-clip.mp4`;
  const p = zoneParts(at, prefZone()), z = (n) => String(n).padStart(2, "0");
  return `${who}-${p.y}-${z(p.m)}-${z(p.d)}-${z(p.h)}${z(p.mi)}${z(p.s)}.mp4`;
}
function levels() {
  const h = state.player.hls;
  return h ? h.levels.map((l, i) => ({ i, height: l.height, label: levelLabel(l), bitrate: l.bitrate, url: [].concat(l.url || l.uri)[0] })) : [];
}
function draw() {
  const len = clip.b - clip.a, lv = levels();
  $("clip-in").value = hms(clip.a); $("clip-out").value = hms(clip.b);
  const sel = $("clip-q"), was = sel.value || String(clipPrefs.height || "");
  sel.textContent = "";
  for (const l of lv.sort((x, y) => y.height - x.height)) {
    const o = document.createElement("option");
    o.value = String(l.height); o.textContent = `${l.label}${len > 0 ? ` · ~${sizeText(l.bitrate / 8 * len)}` : ""}`;
    sel.append(o);
  }
  const playing = lv.find((l) => l.i === state.player.playingLevel());
  sel.value = [...sel.options].some((o) => o.value === was) ? was : playing ? String(playing.height) : sel.options[0]?.value || "";
  const exact = $("clip-exact");
  if (!exact.dataset.touched) exact.checked = len <= EXACT_AUTO;
  const bad = !(len > 0) ? "OUT must come after IN" : len > CLIP_MAX ? `Clips can be up to ${CLIP_MAX / 60} minutes` : "";
  $("clip-len").textContent = bad || `LENGTH ${hms(len)}`;
  $("clip-len").classList.toggle("bad", !!bad);
  $("clip-make").disabled = !!bad || !!clip.busy || !lv.length;
}
function openClip() {
  if (!state.ready || !state.player.isKick) return;
  if (!panel.hidden) { closeClip(); return; }
  const t = state.player.getCurrentTime();
  if (!clip.result) { clip.b = t; clip.a = Math.max(0, t - 30); }
  panel.hidden = false; key.setAttribute("aria-expanded", true);
  draw();
}
function closeClip() { panel.hidden = true; key.setAttribute("aria-expanded", false); }
function setStatus(text, bad = false) { $("clip-status").textContent = text; $("clip-status").classList.toggle("bad", bad); }
function showResult(show) {
  $("clip-result").hidden = !show;
  if (!show) { $("clip-link").hidden = true; $("clip-del").hidden = true; }
}
async function make() {
  const lv = levels().find((l) => String(l.height) === $("clip-q").value);
  if (!lv) return;
  clipPrefs.height = lv.height; saveClipPrefs();
  const a = clip.a, b = clip.b, exact = $("clip-exact").checked;
  clip.busy = new AbortController();
  showResult(false); draw();
  try {
    setStatus("READING THE PLAYLIST…");
    const all = await pieces(lv.url);
    const part = all.filter((p) => p.start + p.dur > a && p.start < b);
    if (!part.length) throw new Error("that part isn't in the recording");
    const file = await fetchPart(part, clip.busy.signal, (n, of) => setStatus(`DOWNLOADING ${n}/${of}`));
    setStatus(exact ? "CUTTING (ENCODING) 0%" : "CUTTING…");
    const r = await cut(file, a - part[0].start, b - part[0].start, exact, (p) => setStatus(`CUTTING (ENCODING) ${Math.round(p * 100)}%`));
    if (clip.url) URL.revokeObjectURL(clip.url);
    clip.result = new Blob([r.bytes], { type: "video/mp4" });
    clip.url = URL.createObjectURL(clip.result);
    $("clip-video").src = clip.url;
    const early = a - part[0].start - r.from;
    setStatus(`READY · ${sizeText(clip.result.size)}${!exact && early > 0.05 ? ` · STARTS ${early.toFixed(1)} S EARLY (KEY FRAME)` : ""}`);
    showResult(true); drawHosts();
  } catch (e) {
    setStatus(clip.busy.signal.aborted ? "STOPPED" : `COULDN'T MAKE IT: ${e.message}`, true);
  } finally {
    clip.busy = null; draw();
  }
}
function drawHosts() {
  const host = HOSTS[clipPrefs.host] ? clipPrefs.host : "femboy";
  $("clip-host").value = host;
  $("clip-time").hidden = host !== "litterbox";
  $("clip-time").value = clipPrefs.litter || "1h";
  const t = $("clip-terms");
  t.href = HOSTS[host].terms; t.textContent = `${HOSTS[host].label} terms`;
  $("clip-keep").textContent = HOSTS[host].keep;
  const big = clip.result && clip.result.size > HOSTS[host].max;
  $("clip-up").disabled = !clip.result || big;
  $("clip-up").title = big ? `Over ${sizeText(HOSTS[host].max)}, ${HOSTS[host].label}'s limit` : "";
}
async function share() {
  const host = $("clip-host").value;
  $("clip-up").disabled = true;
  setStatus(`UPLOADING TO ${HOSTS[host].label.toUpperCase()}…`);
  try {
    const got = await upload(clip.result, clipName(), host);
    $("clip-link").hidden = false; $("clip-url").value = got.link;
    $("clip-del").hidden = !got.del; if (got.del) $("clip-del").href = got.del;
    setStatus("UPLOADED");
    try { await navigator.clipboard.writeText(got.link); flash("Clip link copied"); osd("CLIP LINK COPIED"); } catch { /* the box has it */ }
  } catch (e) { setStatus(e.message.toUpperCase(), true); }
  drawHosts();
}

key.onclick = (e) => { e.stopPropagation(); press("clip-key"); openClip(); };
$("clip-close").onclick = closeClip;
$("clip-in-now").onclick = () => { clip.a = state.player.getCurrentTime(); if (clip.b <= clip.a) clip.b = Math.min(clip.a + 30, state.player.getDuration() || clip.a + 30); draw(); };
$("clip-out-now").onclick = () => { clip.b = state.player.getCurrentTime(); draw(); };
$("clip-in").onchange = () => { const t = readHms($("clip-in").value); if (t !== null) clip.a = t; draw(); };
$("clip-out").onchange = () => { const t = readHms($("clip-out").value); if (t !== null) clip.b = t; draw(); };
$("clip-exact").onchange = () => { $("clip-exact").dataset.touched = "1"; };
$("clip-q").onchange = draw;
$("clip-make").onclick = make;
$("clip-save").onclick = () => {
  if (!clip.result) return;
  const a = document.createElement("a");
  a.href = clip.url; a.download = clipName(); a.click();
  flash("Clip saved"); osd("CLIP SAVED");
};
$("clip-host").onchange = () => { clipPrefs.host = $("clip-host").value; saveClipPrefs(); drawHosts(); };
$("clip-time").onchange = () => { clipPrefs.litter = $("clip-time").value; saveClipPrefs(); drawHosts(); };
$("clip-up").onclick = share;
$("clip-copy").onclick = async () => { try { await navigator.clipboard.writeText($("clip-url").value); flash("Clip link copied"); } catch { $("clip-url").select(); } };
for (const [k, label] of Object.entries(HOSTS)) $("clip-host").add(new Option(label.label, k));
for (const [k, label] of LITTER_TIMES) $("clip-time").add(new Option(label, k));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !panel.hidden) closeClip();
  if (e.key !== "x" || e.ctrlKey || e.metaKey || e.altKey || e.target.closest("select, input, textarea") || key.hidden) return;
  e.preventDefault(); press("clip-key"); openClip();
});
