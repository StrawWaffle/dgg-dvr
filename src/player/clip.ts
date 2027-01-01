import { shortLink } from "../lib/links";
import { hmsRound as hms, readHms } from "../lib/time";
import { $, store, stored } from "../ui/dom";
import { route } from "../ui/nav";
import { now, state } from "./state";
import { copy, flash, osd, press } from "./deck";
import { kickPlayer, levelLabel } from "./kick";
import { momentName } from "./qol";
import { clipSpan, clipUrl } from "./cliplink";
import workerCode from "./clip-worker.js?raw";
import {
  REMOTE_URL, UploadError, applyOff, bytesText, hostById, keptText, offFrom, pickExpiry, pickHost, tags, upload, usableHosts,
  type Expiry, type Host, type OffList, type Uploading,
} from "./upload-hosts";

// The clip panel. Any tape: IN and OUT, and COPY LINK gives a link that plays just that part here
// (cliplink.ts). The rest is the clip maker, for a file (Kick recordings only: they play in our own <video>, and their pieces on
// stream.kick.com may be read by any site). Mark IN and OUT, pick a quality: the page fetches just
// the 12.5 s pieces (.ts) that cover the part, and Mediabunny cuts them into an MP4 in a worker.
// Then save it, or upload it to one of the hosts in upload-hosts.json that take uploads from any
// site (today i.nuuls.com; Litterbox, catbox.moe's temporary host, when it works), and copy the link. Nothing goes anywhere
// unless asked, except the once-a-day read of which hosts are switched off (./upload-hosts.ts).
//
// Mediabunny (MPL-2.0, Vanilagy and contributors) is loaded unchanged from jsDelivr the first time
// a clip is made, pinned by SHA-256 (the same file Glorp's userscript uses). By default the video is
// copied, never encoded again: from the key frame at or before IN (Kick's are a few seconds apart) to
// OUT, with an MP4 edit list saying playback starts at IN, as ffmpeg's own cuts do. Browsers, Apple's
// players and sites that convert uploads with ffmpeg honour it; a player that doesn't shows those
// few seconds first (frozen, or with the sound off). MAX COMPATIBILITY encodes the picture again so
// the file itself starts at IN: slower (about real time at 720p60) and a little softer.

const MEDIABUNNY: [string, string] = ["https://cdn.jsdelivr.net/npm/mediabunny@1.66.0/dist/bundles/mediabunny.min.cjs", "515308bfb924787acc9247f3f9da759ec78cce93b67a5037ed08f9ae46849ea1"];
const CLIP_MAX = 10 * 60; // seconds; longer clips get too big to hold in memory
// localStorage dvr:clip. host: a host id (unknown or switched off: the file's default); times: the
// expiry code picked per host (unset: the host's defaultExpiry); told: the note on where clips go
// was read (a host saved before it is dropped). litter is the old name of times.litterbox.
let clipPrefs: { height?: number; encode?: boolean; host?: string; times?: Record<string, string>; told?: boolean; chosen?: boolean; litter?: string } = {};
const saveClipPrefs = () => store("dvr:clip", clipPrefs);

const sizeText = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

// ---------- the worker ----------
let mbCode: Promise<string> | null = null;
async function mediabunny(): Promise<string> {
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
async function cut(file: Blob, start: number, end: number, encode: boolean, progress: (p: number) => void): Promise<{ bytes: ArrayBuffer }> {
  const code = await mediabunny();
  const url = URL.createObjectURL(new Blob([code, "\n;", workerCode], { type: "text/javascript" }));
  const w = new Worker(url);
  try {
    return await new Promise((ok, fail) => {
      w.onerror = (e) => { e.preventDefault?.(); fail(new Error("the video tools stopped" + (e.message ? `: ${e.message}` : ""))); };
      w.onmessage = (e: MessageEvent<{ progress?: number; error?: string; bytes?: ArrayBuffer }>) => {
        const r = e.data;
        if (typeof r.progress === "number") progress(r.progress);
        else if (r.error) fail(new Error(r.error));
        else ok(r as { bytes: ArrayBuffer });
      };
      w.postMessage({ file, start, end, encode });
    });
  } finally { w.terminate(); URL.revokeObjectURL(url); }
}

// ---------- the pieces ----------
interface Piece { start: number; dur: number; url: string }
// The quality's playlist: [{ start, dur, url }], times from the recording's start.
async function pieces(levelUrl: string): Promise<Piece[]> {
  const r = await fetch(levelUrl);
  if (!r.ok) throw new Error(`Kick didn't give the playlist (${r.status})`);
  const out: Piece[] = [];
  let t = 0, dur: number | null = null;
  for (const line of (await r.text()).split(/\r?\n/)) {
    const inf = /^#EXTINF:([\d.]+)/.exec(line);
    if (inf) { dur = parseFloat(inf[1]!); continue; }
    if (!line || line.startsWith("#") || dur === null) continue;
    out.push({ start: t, dur, url: new URL(line, levelUrl).toString() });
    t += dur; dur = null;
  }
  return out;
}
async function fetchPart(list: Piece[], signal: AbortSignal, progress: (n: number, of: number) => void): Promise<Blob> {
  const blobs: Blob[] = [];
  for (let i = 0; i < list.length; i++) {
    const r = await fetch(list[i]!.url, { signal });
    if (!r.ok) throw new Error(`Kick didn't give piece ${i + 1} (${r.status})`);
    blobs.push(await r.blob());
    progress(i + 1, list.length);
  }
  return new Blob(blobs, { type: "video/mp2t" });
}

// ---------- which hosts are switched off ----------
// localStorage dvr:upload-hosts: { at, off } from the last read of the published host file. Read
// when the upload part shows and the last read is over a day old; a failed read changes nothing.
const HOSTS_KEY = "dvr:upload-hosts", DAY = 86400e3;
let checked = false; // once per page load at most
function storedOff(): { at: number; off: OffList } {
  const s = stored<{ at?: unknown; off?: unknown }>(HOSTS_KEY, {});
  const off = s && s.off && typeof s.off === "object" ? Object.entries(s.off as Record<string, unknown>).map(([id, note]) => ({ id, off: true, offNote: note })) : [];
  return { at: s && typeof s.at === "number" ? s.at : 0, off: offFrom({ hosts: off }) };
}
async function checkHosts() {
  const last = storedOff().at, t = Date.now();
  if (checked || (last <= t && t - last < DAY)) return;
  checked = true;
  try {
    const r = await fetch(REMOTE_URL, { credentials: "omit" });
    if (!r.ok) return;
    const off = offFrom(await r.json());
    store(HOSTS_KEY, { at: Date.now(), off });
    applyOff(off);
    drawHosts(); drawUploads();
  } catch { /* nothing changes */ }
}

// ---------- my uploads ----------
// The last 20 clips uploaded from this browser, newest first (localStorage dvr:uploads, never sent
// anywhere), as Glorp keeps its own: the link to copy and when the host deletes it. Rows from a host
// that's switched off say so instead (femboy.beauty's, from before it went offline on 6 Dec 2026).
const UPLOADS_KEY = "dvr:uploads", UPLOADS_MAX = 20;
interface Upload { host: string; link: string; at: number; expires: number | null; title: string; thumb: string | null; deleted?: boolean }
function loadUploads(): Upload[] {
  const list = stored<unknown>(UPLOADS_KEY, []);
  const t = Date.now();
  return (Array.isArray(list) ? (list as Upload[]) : []).filter((u) => u && typeof u.link === "string" && hostById(u.host) && !(u.expires && u.expires <= t)).slice(0, UPLOADS_MAX);
}
function saveUploads(list: Upload[]) {
  try { if (list.length || localStorage.getItem(UPLOADS_KEY)) localStorage.setItem(UPLOADS_KEY, JSON.stringify(list.slice(0, UPLOADS_MAX))); } catch { /* storage off: not kept */ }
}
// A small JPEG of the clip's first frame, from the preview that's already loaded.
function clipThumb(): string | null {
  const v = $<HTMLVideoElement>("clip-video");
  if (!v.videoWidth) return null;
  const c = document.createElement("canvas"), s = 96 / v.videoWidth;
  c.width = 96; c.height = Math.round(v.videoHeight * s);
  try { c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height); return c.toDataURL("image/jpeg", 0.7); } catch { return null; }
}
function addUpload(h: Host, e: Expiry | undefined, link: string, title: string) {
  const at = Date.now();
  const row: Upload = { host: h.id, link, at, expires: h.keeps === "expiry" && e ? at + e.hours * 3600e3 : null, title, thumb: clipThumb() };
  saveUploads([row, ...loadUploads().filter((u) => u.link !== link)]);
  drawUploads();
}
const when = (ms: number) => { const d = new Date(ms), today = d.toDateString() === new Date().toDateString(); return (today ? "" : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " ") + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
function drawUploads() {
  const list = loadUploads(), box = $("clip-uploads"), head = $("clip-mine");
  saveUploads(list); // drops the ones the host has deleted by now
  head.textContent = `${box.hidden ? "▸" : "▾"} MY UPLOADS · ${list.length}`;
  head.setAttribute("aria-expanded", String(!box.hidden));
  if (box.hidden) return;
  box.textContent = "";
  const note = document.createElement("p");
  note.className = "fine";
  note.textContent = list.length ? `The last ${UPLOADS_MAX} clips uploaded from this browser, kept only here.` : "Nothing uploaded from this browser yet.";
  box.append(note);
  for (const u of list) {
    const h = hostById(u.host)!, dead = h.off || u.deleted;
    const li = document.createElement("div");
    li.className = "up";
    if (u.thumb) { const img = document.createElement("img"); img.src = u.thumb; img.alt = ""; li.append(img); }
    const info = document.createElement("div");
    info.className = "info";
    const a = document.createElement(dead ? "span" : "a");
    if (a instanceof HTMLAnchorElement) { a.href = u.link; a.target = "_blank"; a.rel = "noopener noreferrer"; }
    a.className = "name"; a.textContent = u.title || u.link;
    const fate = u.deleted ? "deleted" : h.off ? "" : u.expires ? `gone at ${when(u.expires)}` : "kept, can't be deleted from here";
    const meta = document.createElement("span");
    meta.textContent = `${h.label} · ${when(u.at)}${fate ? ` · ${fate}` : ""}`;
    info.append(a, meta);
    if (h.off && !u.deleted) { const w = document.createElement("span"); w.className = "bad"; w.textContent = h.offNote || `${h.label} is switched off; its links may not work.`; info.append(w); }
    if (!dead) {
      const acts = document.createElement("div");
      acts.className = "acts";
      const b = document.createElement("button");
      b.type = "button"; b.textContent = "COPY";
      b.onclick = async () => { try { await navigator.clipboard.writeText(u.link); b.textContent = "COPIED"; } catch { /* the link is there */ } };
      acts.append(b);
      info.append(acts);
    }
    li.append(info);
    box.append(li);
  }
}

// ---------- the panel ----------
const clip: { a: number; b: number; busy: AbortController | null; result: Blob | null; url: string | null } = { a: 0, b: 0, busy: null, result: null, url: null };
let panel: HTMLElement, key: HTMLElement;
function clipName() { return momentName(clip.a, ".mp4", hms(clip.a).replace(/:/g, "") + "-clip"); }
function levels() {
  const h = kickPlayer()?.hls;
  return h ? h.levels.map((l, i) => ({ i, height: l.height, label: levelLabel(l), bitrate: l.bitrate, url: l.uri })) : [];
}
function draw() {
  const len = clip.b - clip.a, lv = levels(), v = state.vod;
  panel.classList.toggle("link-only", !kickPlayer());
  // A link to a live recording would open at the live edge; a Kick recording's dies with it.
  $("clip-share").hidden = $("clip-share-note").hidden = !!v?.live;
  $<HTMLButtonElement>("clip-share").disabled = !(len > 0);
  $("clip-share-note").textContent = v?.kick ? "Plays here with chat, until Kick deletes the recording. Nothing is uploaded." : "Plays here with chat. Nothing is uploaded.";
  $<HTMLInputElement>("clip-in").value = hms(clip.a); $<HTMLInputElement>("clip-out").value = hms(clip.b);
  const sel = $<HTMLSelectElement>("clip-q"), was = sel.value || String(clipPrefs.height || "");
  sel.textContent = "";
  for (const l of lv.sort((x, y) => y.height - x.height)) {
    const o = document.createElement("option");
    o.value = String(l.height); o.textContent = `${l.label}${len > 0 ? ` · ~${sizeText(l.bitrate / 8 * len)}` : ""}`;
    sel.append(o);
  }
  const on = lv.find((l) => l.i === kickPlayer()?.playingLevel());
  sel.value = [...sel.options].some((o) => o.value === was) ? was : on ? String(on.height) : sel.options[0]?.value || "";
  const bad = !(len > 0) ? "OUT must come after IN" : len > CLIP_MAX && kickPlayer() ? `A file can be up to ${CLIP_MAX / 60} minutes` : "";
  $("clip-len").textContent = bad || `LENGTH ${hms(len)}`;
  $("clip-len").classList.toggle("bad", !!bad);
  $<HTMLButtonElement>("clip-make").disabled = !!bad || !!clip.busy || !lv.length;
}
function openClip() {
  if (!state.ready || !state.vod || state.vod.clock) return;
  if (!panel.hidden) { closeClip(); return; }
  const t = now();
  const part = clipSpan();
  if (!clip.result) {
    if (part) { clip.a = part.a; clip.b = part.b; } // opened from a clip's link: that part, to adjust
    else if (t < 5) { clip.a = 0; clip.b = 30; }
    else { clip.b = t; clip.a = Math.max(0, t - 30); }
  }
  panel.hidden = false; key.setAttribute("aria-expanded", "true");
  draw(); drawUploads();
}
function closeClip() { panel.hidden = true; key.setAttribute("aria-expanded", "false"); }
/** Another tape: a clip of the last one, or one being made, goes. */
export function clipTapeChanged(): void {
  clip.busy?.abort(); sending?.cancel(); failed = false;
  if (clip.url) URL.revokeObjectURL(clip.url);
  clip.result = null; clip.url = null;
  $<HTMLVideoElement>("clip-video").removeAttribute("src");
  showResult(false); setStatus("");
  closeClip();
}
function setStatus(text: string, bad = false) { $("clip-status").textContent = text; $("clip-status").classList.toggle("bad", bad); }
function showResult(show: boolean) {
  $("clip-result").hidden = !show;
  if (!show) $("clip-link").hidden = true;
  else void checkHosts();
}
async function make() {
  const lv = levels().find((l) => String(l.height) === $<HTMLSelectElement>("clip-q").value), player = kickPlayer();
  if (!lv || !player) return;
  clipPrefs.height = lv.height; saveClipPrefs();
  const a = clip.a, b = clip.b, encode = $<HTMLInputElement>("clip-encode").checked;
  clipPrefs.encode = encode; saveClipPrefs();
  const busy = clip.busy = new AbortController();
  showResult(false); draw();
  try {
    setStatus("READING THE PLAYLIST…");
    const all = await pieces(lv.url);
    // Where Kick saved the stream in pieces, a clip comes from the one playing (its playlist was read).
    if (player.partAt(a) !== player.playingPart || player.partAt(b) !== player.playingPart)
      throw new Error(player.partAt(a) !== player.partAt(b) ? "Kick saved this stream in two recordings, and a clip can't cross from one to the other" : "play that part first, then clip it");
    const ka = player.inner(a), kb = player.inner(b); // in the recording's own time
    const part = all.filter((p) => p.start + p.dur > ka && p.start < kb);
    if (!part.length) throw new Error("that part isn't in the recording");
    const file = await fetchPart(part, busy.signal, (n, of) => setStatus(`DOWNLOADING ${n}/${of}`));
    setStatus(encode ? "ENCODING 0%" : "CUTTING…");
    const r = await cut(file, ka - part[0]!.start, kb - part[0]!.start, encode, (p) => setStatus(`ENCODING ${Math.round(p * 100)}%`));
    if (clip.url) URL.revokeObjectURL(clip.url);
    clip.result = new Blob([r.bytes], { type: "video/mp4" });
    clip.url = URL.createObjectURL(clip.result);
    $<HTMLVideoElement>("clip-video").src = clip.url;
    setStatus(`READY · ${sizeText(clip.result.size)}`);
    failed = false; showResult(true); drawHosts();
  } catch (e) {
    setStatus(busy.signal.aborted ? "STOPPED" : `COULDN'T MAKE IT: ${(e as Error).message}`, true);
  } finally {
    clip.busy = null; draw();
  }
}
// ---------- the upload part ----------
let sending: Uploading | null = null;
let failed = false; // the last upload failed: offer another host
const fits = (h: Host) => !clip.result || !h.maxBytes || clip.result.size <= h.maxBytes;
const mb = (n: number) => { const v = n / 1048576; return v < 10 ? v.toFixed(1) : String(Math.round(v)); };
function fill(sel: HTMLSelectElement, opts: [string, string][]) {
  const k = opts.map((o) => o.join("=")).join("|");
  if (sel.dataset.k === k) return;
  sel.dataset.k = k; sel.textContent = "";
  for (const [v, label] of opts) sel.add(new Option(label, v));
}
// The first time: where clips go (the default host, today i.nuuls.com: kept for an unknown time,
// can't be deleted), with OK, and the other hosts that delete clips after a time (Litterbox, when it
// works) to pick instead.
function drawFirst() {
  const h = pickHost(undefined), box = $("clip-first-opts");
  box.textContent = "";
  if (!h) return;
  $("clip-first-text").textContent = `CLIPS GO TO ${h.label.toUpperCase()} · ${keptText(h, pickExpiry(h, undefined))} · ${h.canDelete === "none" ? "CAN'T BE DELETED" : "CAN BE DELETED"}`;
  $("clip-first-note").textContent = h.keepsNote || "";
  $("clip-first-note").hidden = !h.keepsNote;
  const choose = (to: Host) => { clipPrefs.host = to.id; clipPrefs.told = true; saveClipPrefs(); drawHosts(); $("clip-up").focus(); };
  const ok = document.createElement("button");
  ok.type = "button"; ok.className = "go"; ok.textContent = "OK"; ok.onclick = () => choose(h);
  box.append(ok);
  for (const x of usableHosts().filter((x) => x.id !== h.id && x.keeps === "expiry")) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = `${x.label.toUpperCase()} INSTEAD · ${keptText(x, pickExpiry(x, undefined))}`;
    b.title = tags(x).join(" · ").toLowerCase(); b.onclick = () => choose(x);
    box.append(b);
  }
}
function drawHosts() {
  const list = usableHosts(), h = pickHost(clipPrefs.host);
  const first = !clipPrefs.told && list.length > 0 && !sending;
  $("clip-first").hidden = !first; $("clip-send").hidden = first;
  if (first) drawFirst();
  const hs = $<HTMLSelectElement>("clip-host"), ts = $<HTMLSelectElement>("clip-time"), up = $<HTMLButtonElement>("clip-up");
  const why = $("clip-why"), other = $<HTMLButtonElement>("clip-other"), terms = $<HTMLAnchorElement>("clip-terms"), tagList = $("clip-tags");
  fill(hs, list.map((x) => [x.id, x.label]));
  hs.hidden = list.length < 2;
  up.hidden = !!sending; $("clip-cancel").hidden = !sending;
  hs.disabled = ts.disabled = !!sending;
  tagList.textContent = "";
  if (!h) {
    $("clip-to").textContent = "NO UPLOAD HOST IS WORKING RIGHT NOW · SAVE THE MP4 INSTEAD";
    up.disabled = true; ts.hidden = true; terms.hidden = true; why.hidden = true; other.hidden = true;
    return;
  }
  hs.value = h.id;
  const e = pickExpiry(h, clipPrefs.times?.[h.id]);
  fill(ts, (h.expiries || []).map((x) => [x.code, x.label.toUpperCase()]));
  ts.hidden = !h.expiries?.length;
  if (e) ts.value = e.code;
  $("clip-to").textContent = `TO ${h.label.toUpperCase()} · ${keptText(h, e)} · ${h.chatPreviews ? "PREVIEWED" : "NOT PREVIEWED"} IN DGG CHAT`;
  for (const t of tags(h)) { const li = document.createElement("li"); li.textContent = t; tagList.append(li); }
  terms.hidden = false; terms.href = h.terms; terms.textContent = `${h.label} terms`;
  const big = !fits(h);
  why.hidden = !big;
  if (big) why.textContent = `TOO BIG FOR ${h.label.toUpperCase()}: ${sizeText(clip.result!.size)}, ITS LIMIT IS ${bytesText(h.maxBytes!)}. MAKE A SHORTER CLIP OR PICK A LOWER QUALITY.`;
  up.disabled = !clip.result || big || !!sending;
  const alt = (big || failed) && !sending ? list.find((x) => x.id !== h.id && fits(x)) : undefined;
  other.hidden = !alt;
  if (alt) {
    other.textContent = `UPLOAD TO ${alt.label.toUpperCase()} INSTEAD · ${keptText(alt, alt.keeps === "expiry" ? timeFor(alt) : undefined)}`;
    other.title = tags(alt).join(" · ").toLowerCase();
    other.onclick = () => void share(alt);
  }
}
/**
 * The time to upload to [h] for: its saved one, else (a fallback host never picked) the one closest
 * to the chosen host's time, when that host has times.
 */
function timeFor(h: Host): Expiry | undefined {
  const saved = clipPrefs.times?.[h.id], main = pickHost(clipPrefs.host);
  if (saved || !main || main.id === h.id || !h.expiries?.length) return pickExpiry(h, saved);
  const want = pickExpiry(main, clipPrefs.times?.[main.id])?.hours;
  if (want === undefined) return pickExpiry(h, saved);
  return h.expiries.reduce((a, b) => (Math.abs(b.hours - want) < Math.abs(a.hours - want) ? b : a));
}
async function share(to?: Host) {
  const h = to || pickHost(clipPrefs.host), blob = clip.result;
  if (!h || !blob || sending || !fits(h)) { drawHosts(); return; }
  const e = h.keeps === "expiry" ? timeFor(h) : undefined, name = clipName();
  failed = false;
  $("clip-link").hidden = true;
  setStatus(`UPLOADING TO ${h.label.toUpperCase()}…`);
  const job = sending = upload(h, blob, name, e, (n, of) => setStatus(`UPLOADING ${mb(n)} / ${mb(of)} MB`));
  drawHosts();
  try {
    const link = await job.done;
    $("clip-link").hidden = false; $<HTMLInputElement>("clip-url").value = link;
    addUpload(h, e, link, name.replace(/\.mp4$/, ""));
    setStatus("UPLOADED · IN MY UPLOADS BELOW");
    try { await navigator.clipboard.writeText(link); flash("Clip link copied"); osd("CLIP LINK COPIED"); } catch { /* the box has it */ }
  } catch (err) {
    const x = err as UploadError;
    if (x.kind === "cancelled") setStatus("UPLOAD CANCELLED");
    else { failed = true; setStatus(`COULDN'T UPLOAD: ${x.message.toUpperCase()}`, true); }
  } finally {
    if (sending === job) sending = null;
    drawHosts();
  }
}

export function initClip(): void {
  clipPrefs = stored("dvr:clip", {});
  if (!clipPrefs || typeof clipPrefs !== "object") clipPrefs = {};
  if (clipPrefs.litter) { clipPrefs.times = { litterbox: clipPrefs.litter, ...clipPrefs.times }; delete clipPrefs.litter; saveClipPrefs(); }
  // A host picked before the note on where clips go (Litterbox, femboy.beauty) gives way to the default.
  if (!clipPrefs.told && (clipPrefs.host || clipPrefs.chosen)) { delete clipPrefs.host; delete clipPrefs.chosen; saveClipPrefs(); }
  applyOff(storedOff().off);
  panel = $("clip-panel"); key = $("clip-key");
  key.onclick = (e) => { e.stopPropagation(); press("clip-key"); openClip(); };
  $("clip-close").onclick = closeClip;
  $("clip-in-now").onclick = () => { clip.a = now(); if (clip.b <= clip.a) clip.b = Math.min(clip.a + 30, state.player!.getDuration() || clip.a + 30); draw(); };
  $("clip-out-now").onclick = () => { clip.b = now(); draw(); };
  $("clip-in").onchange = () => { const t = readHms($<HTMLInputElement>("clip-in").value); if (t !== null) clip.a = t; draw(); };
  $("clip-out").onchange = () => { const t = readHms($<HTMLInputElement>("clip-out").value); if (t !== null) clip.b = t; draw(); };
  $<HTMLInputElement>("clip-encode").checked = !!clipPrefs.encode;
  $("clip-q").onchange = draw;
  $("clip-make").onclick = make;
  $("clip-share").onclick = () => void copy(shortLink(clipUrl({ a: Math.floor(clip.a), b: clip.b })), "Clip link copied");
  $("clip-save").onclick = () => {
    if (!clip.result || !clip.url) return;
    const a = document.createElement("a");
    a.href = clip.url; a.download = clipName(); a.click();
    flash("Clip saved"); osd("CLIP SAVED");
  };
  $("clip-host").onchange = () => { clipPrefs.host = $<HTMLSelectElement>("clip-host").value; failed = false; saveClipPrefs(); drawHosts(); };
  $("clip-time").onchange = () => {
    const h = pickHost(clipPrefs.host);
    if (h) { clipPrefs.times = { ...clipPrefs.times, [h.id]: $<HTMLSelectElement>("clip-time").value }; saveClipPrefs(); }
    drawHosts();
  };
  $("clip-up").onclick = () => void share();
  $("clip-cancel").onclick = () => sending?.cancel();
  $("clip-mine").onclick = () => { $("clip-uploads").hidden = !$("clip-uploads").hidden; drawUploads(); };
  $("clip-copy").onclick = async () => { try { await navigator.clipboard.writeText($<HTMLInputElement>("clip-url").value); flash("Clip link copied"); } catch { $<HTMLInputElement>("clip-url").select(); } };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) closeClip();
    if (e.key !== "x" || route() !== "player" || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest("select, input, textarea") || $("clip-wrap").hidden) return;
    e.preventDefault(); press("clip-key"); openClip();
  });
}
