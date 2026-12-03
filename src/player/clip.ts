import { hmsRound as hms, readHms } from "../lib/time";
import { $, store, stored } from "../ui/dom";
import { icon } from "../ui/display";
import { route } from "../ui/nav";
import { now, state } from "./state";
import { flash, osd, press } from "./deck";
import { kickPlayer, levelLabel } from "./kick";
import { momentName } from "./qol";
import workerCode from "./clip-worker.js?raw";

// The clip maker (Kick recordings only: they play in our own <video>, and their pieces on
// stream.kick.com may be read by any site). Mark IN and OUT, pick a quality: the page fetches just
// the 12.5 s pieces (.ts) that cover the part, and Mediabunny cuts them into an MP4 in a worker.
// Then save it, or upload it to femboy.beauty or Litterbox (catbox.moe's temporary host), both of
// which take uploads from any site, and copy the link. Nothing goes anywhere unless asked.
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
type Host = "femboy" | "litterbox";
const HOSTS: Record<Host, { label: string; max: number; terms: string; keep: string }> = {
  femboy: { label: "femboy.beauty", max: 50 * 1048576, terms: "https://femboy.beauty/terms", keep: "kept on femboy.beauty (you get a delete link)" },
  litterbox: { label: "Litterbox (catbox.moe)", max: 1024 * 1048576, terms: "https://catbox.moe/legal.php", keep: "deleted after the time picked" },
};
const LITTER_TIMES: [string, string][] = [["1h", "1 HOUR"], ["12h", "12 HOURS"], ["24h", "1 DAY"], ["72h", "3 DAYS"]];
let clipPrefs: { height?: number; encode?: boolean; host?: string; litter?: string } = {};
const saveClipPrefs = () => store("dvr:clip", clipPrefs);
const isHost = (h: string | undefined): h is Host => !!h && h in HOSTS;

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

// ---------- uploading ----------
interface Uploaded { link: string; del: string | null }
async function upload(blob: Blob, name: string, host: Host): Promise<Uploaded> {
  const form = new FormData();
  let url: string, read: (text: string) => { link?: string; del: string | null };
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
  let r: Response;
  try { r = await fetch(url, { method: "POST", body: form, credentials: "omit" }); } catch { throw new Error(`Couldn't reach ${HOSTS[host].label}.`); }
  let got: { link?: string; del: string | null } | null = null;
  try { got = r.ok ? read(await r.text()) : null; } catch { got = null; }
  if (!got || !got.link || !own.test(got.link)) throw new Error(`${HOSTS[host].label} didn't take it (${r.status}).`);
  if (!femboyDeleteUrl(got.del)) got.del = null;
  return { link: got.link, del: got.del };
}

// ---------- my uploads ----------
// The last 20 clips uploaded from this browser, newest first (localStorage dvr:uploads, never sent
// anywhere), as Glorp keeps its own: the link to copy, when Litterbox deletes it, and Delete for
// femboy.beauty's (its delete link's page calls GET /api/delete?key=<key>, answered {"success":true}).
// Nothing goes on the network here but a delete asked for.
const UPLOADS_KEY = "dvr:uploads", UPLOADS_MAX = 20;
const LITTER_MS: Record<string, number> = { "1h": 3600e3, "12h": 43200e3, "24h": 86400e3, "72h": 259200e3 };
interface Upload { host: Host; link: string; at: number; expires: number | null; title: string; thumb: string | null; del?: string; deleted?: boolean }
function femboyDeleteUrl(link: string | null | undefined): string | null {
  const m = /^https:\/\/((?:[a-z0-9-]+\.)*femboy\.beauty)\/delete\/?\?([A-Za-z0-9._~-]+)$/.exec(String(link || ""));
  return m ? `https://${m[1]}/api/delete?key=${m[2]}` : null;
}
function loadUploads(): Upload[] {
  const list = stored<unknown>(UPLOADS_KEY, []);
  const t = Date.now();
  return (Array.isArray(list) ? (list as Upload[]) : []).filter((u) => u && typeof u.link === "string" && isHost(u.host) && !(u.expires && u.expires <= t)).slice(0, UPLOADS_MAX);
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
function addUpload(host: Host, got: Uploaded, title: string) {
  const at = Date.now(), kept = host === "litterbox" ? LITTER_MS[clipPrefs.litter || "1h"] : null;
  const row: Upload = { host, link: got.link, at, expires: kept ? at + kept : null, title, thumb: clipThumb() };
  if (got.del) row.del = got.del;
  saveUploads([row, ...loadUploads().filter((u) => u.link !== got.link)]);
  drawUploads();
}
const uploadsUi: { ask: string | null; busy: Record<string, boolean>; why: Record<string, string> } = { ask: null, busy: {}, why: {} };
async function deleteUpload(link: string) {
  uploadsUi.busy[link] = true; delete uploadsUi.why[link]; drawUploads();
  try {
    const row = loadUploads().find((u) => u.link === link), api = row && femboyDeleteUrl(row.del);
    if (!api) throw new Error("no delete link was kept for it");
    let r: Response;
    try { r = await fetch(api, { credentials: "omit" }); } catch { throw new Error("couldn't reach femboy.beauty"); }
    let j: { success?: unknown; message?: unknown } | null = null;
    try { j = await r.json(); } catch { j = null; }
    if (!(r.ok && j && j.success === true)) {
      const msg = j && typeof j.message === "string" ? j.message.replace(/[\u0000-\u001f]/g, " ").slice(0, 160) : "";
      throw new Error(r.status === 503 ? "femboy.beauty is down for maintenance, try later" : `femboy.beauty didn't delete it${msg ? `: ${msg}` : ""} (${r.status})`);
    }
    saveUploads(loadUploads().map((u) => (u.link === link ? { ...u, deleted: true, del: undefined } : u)));
  } catch (e) { uploadsUi.why[link] = (e as Error).message; }
  delete uploadsUi.busy[link];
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
    const li = document.createElement("div");
    li.className = "up";
    if (u.thumb) { const img = document.createElement("img"); img.src = u.thumb; img.alt = ""; li.append(img); }
    const info = document.createElement("div");
    info.className = "info";
    const a = document.createElement("a");
    a.href = u.link; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = u.title || u.link;
    const fate = u.deleted ? "deleted" : u.expires ? `gone at ${when(u.expires)}` : u.del ? "kept until you delete it" : "no delete link";
    const meta = document.createElement("span");
    meta.textContent = `${HOSTS[u.host].label} · ${when(u.at)} · ${fate}`;
    info.append(a, meta);
    if (uploadsUi.why[u.link]) { const w = document.createElement("span"); w.className = "bad"; w.textContent = uploadsUi.why[u.link]!; info.append(w); }
    const acts = document.createElement("div");
    acts.className = "acts";
    const btn = (text: string, fn: (e: MouseEvent) => void, cls = "") => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.className = cls; b.onclick = fn; acts.append(b); return b; };
    if (!u.deleted) btn("COPY", async (e) => { try { await navigator.clipboard.writeText(u.link); (e.target as HTMLElement).textContent = "COPIED"; } catch { /* the link is there */ } });
    if (!u.deleted && femboyDeleteUrl(u.del)) {
      if (uploadsUi.ask === u.link) {
        const q = document.createElement("span"); q.className = "bad"; q.textContent = "Delete for everyone?"; acts.append(q);
        btn("DELETE", () => { uploadsUi.ask = null; void deleteUpload(u.link); }, "warn");
        btn("CANCEL", () => { uploadsUi.ask = null; drawUploads(); });
      } else btn(uploadsUi.busy[u.link] ? "DELETING…" : "DELETE", () => { uploadsUi.ask = u.link; drawUploads(); }, "warn").disabled = !!uploadsUi.busy[u.link];
    }
    info.append(acts);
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
  const len = clip.b - clip.a, lv = levels();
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
  const bad = !(len > 0) ? "OUT must come after IN" : len > CLIP_MAX ? `Clips can be up to ${CLIP_MAX / 60} minutes` : "";
  $("clip-len").textContent = bad || `LENGTH ${hms(len)}`;
  $("clip-len").classList.toggle("bad", !!bad);
  $<HTMLButtonElement>("clip-make").disabled = !!bad || !!clip.busy || !lv.length;
}
function openClip() {
  if (!state.ready || !kickPlayer()) return;
  if (!panel.hidden) { closeClip(); return; }
  const t = now();
  if (!clip.result) { clip.b = t; clip.a = Math.max(0, t - 30); }
  panel.hidden = false; key.setAttribute("aria-expanded", "true");
  draw(); drawUploads();
}
function closeClip() { panel.hidden = true; key.setAttribute("aria-expanded", "false"); }
/** Another tape: a clip of the last one, or one being made, goes. */
export function clipTapeChanged(): void {
  clip.busy?.abort();
  if (clip.url) URL.revokeObjectURL(clip.url);
  clip.result = null; clip.url = null;
  $<HTMLVideoElement>("clip-video").removeAttribute("src");
  showResult(false); setStatus("");
  closeClip();
}
function setStatus(text: string, bad = false) { $("clip-status").textContent = text; $("clip-status").classList.toggle("bad", bad); }
function showResult(show: boolean) {
  $("clip-result").hidden = !show;
  if (!show) { $("clip-link").hidden = true; $("clip-del").hidden = true; }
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
    showResult(true); drawHosts();
  } catch (e) {
    setStatus(busy.signal.aborted ? "STOPPED" : `COULDN'T MAKE IT: ${(e as Error).message}`, true);
  } finally {
    clip.busy = null; draw();
  }
}
function drawHosts() {
  const host: Host = isHost(clipPrefs.host) ? clipPrefs.host : "femboy";
  $<HTMLSelectElement>("clip-host").value = host;
  $("clip-time").hidden = host !== "litterbox";
  $<HTMLSelectElement>("clip-time").value = clipPrefs.litter || "1h";
  const t = $<HTMLAnchorElement>("clip-terms");
  t.href = HOSTS[host].terms; t.textContent = `${HOSTS[host].label} terms`;
  $("clip-keep").textContent = HOSTS[host].keep;
  const big = !!clip.result && clip.result.size > HOSTS[host].max;
  const up = $<HTMLButtonElement>("clip-up");
  up.disabled = !clip.result || big;
  up.title = big ? `Over ${sizeText(HOSTS[host].max)}, ${HOSTS[host].label}'s limit` : "";
}
async function share() {
  const v = $<HTMLSelectElement>("clip-host").value, host: Host = isHost(v) ? v : "femboy";
  if (!clip.result) return;
  $<HTMLButtonElement>("clip-up").disabled = true;
  setStatus(`UPLOADING TO ${HOSTS[host].label.toUpperCase()}…`);
  try {
    const got = await upload(clip.result, clipName(), host);
    $("clip-link").hidden = false; $<HTMLInputElement>("clip-url").value = got.link;
    $("clip-del").hidden = !got.del; if (got.del) $<HTMLAnchorElement>("clip-del").href = got.del;
    addUpload(host, got, clipName().replace(/\.mp4$/, ""));
    setStatus("UPLOADED · IN MY UPLOADS BELOW");
    try { await navigator.clipboard.writeText(got.link); flash("Clip link copied"); osd("CLIP LINK COPIED"); } catch { /* the box has it */ }
  } catch (e) { setStatus((e as Error).message.toUpperCase(), true); }
  drawHosts();
}

export function initClip(): void {
  clipPrefs = stored("dvr:clip", {});
  panel = $("clip-panel"); key = $("clip-key");
  key.innerHTML = icon("scissors");
  key.onclick = (e) => { e.stopPropagation(); press("clip-key"); openClip(); };
  $("clip-close").onclick = closeClip;
  $("clip-in-now").onclick = () => { clip.a = now(); if (clip.b <= clip.a) clip.b = Math.min(clip.a + 30, state.player!.getDuration() || clip.a + 30); draw(); };
  $("clip-out-now").onclick = () => { clip.b = now(); draw(); };
  $("clip-in").onchange = () => { const t = readHms($<HTMLInputElement>("clip-in").value); if (t !== null) clip.a = t; draw(); };
  $("clip-out").onchange = () => { const t = readHms($<HTMLInputElement>("clip-out").value); if (t !== null) clip.b = t; draw(); };
  $<HTMLInputElement>("clip-encode").checked = !!clipPrefs.encode;
  $("clip-q").onchange = draw;
  $("clip-make").onclick = make;
  $("clip-save").onclick = () => {
    if (!clip.result || !clip.url) return;
    const a = document.createElement("a");
    a.href = clip.url; a.download = clipName(); a.click();
    flash("Clip saved"); osd("CLIP SAVED");
  };
  $("clip-host").onchange = () => { clipPrefs.host = $<HTMLSelectElement>("clip-host").value; saveClipPrefs(); drawHosts(); };
  $("clip-time").onchange = () => { clipPrefs.litter = $<HTMLSelectElement>("clip-time").value; saveClipPrefs(); drawHosts(); };
  $("clip-up").onclick = share;
  $("clip-mine").onclick = () => { $("clip-uploads").hidden = !$("clip-uploads").hidden; drawUploads(); };
  $("clip-copy").onclick = async () => { try { await navigator.clipboard.writeText($<HTMLInputElement>("clip-url").value); flash("Clip link copied"); } catch { $<HTMLInputElement>("clip-url").select(); } };
  for (const [k, h] of Object.entries(HOSTS)) $<HTMLSelectElement>("clip-host").add(new Option(h.label, k));
  for (const [k, label] of LITTER_TIMES) $<HTMLSelectElement>("clip-time").add(new Option(label, k));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) closeClip();
    if (e.key !== "x" || route() !== "player" || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest("select, input, textarea") || $("clip-wrap").hidden) return;
    e.preventDefault(); press("clip-key"); openClip();
  });
}
