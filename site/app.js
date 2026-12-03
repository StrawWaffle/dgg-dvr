"use strict";
// DGG DVR: a YouTube VOD with destiny.gg chat replayed beside it.
// Chat comes from vyneer.me/tools/logs in 30-minute pieces; start times from data/vods.json.

const LOGS = "https://vyneer.me/tools/logs";
const PIECE = 1800; // seconds of chat per request
const KEEP = 400; // lines kept in the chat list

const $ = (id) => document.getElementById(id);
const state = {
  vods: [], vod: null, player: null, ready: false,
  pieces: new Map(), // piece index -> [{ts, nick, flairs, text}] | Promise
  last: null, delay: 0, focus: null, minutes: [], loadGen: 0,
};
let flairs = new Map(), emoteRe = null;

// ---------- time helpers ----------
const fmt = (s) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0");
};
const linkTime = (s) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h ? h + "h" : "") + (h || m ? m + "m" : "") + x + "s";
};
const parseTime = (v) => {
  if (!v) return null;
  if (/^\d+$/.test(v)) return +v;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
};
const iso = (u) => new Date(u * 1000).toISOString().replace(".000", "");

// Corrections measured per hour of video (cuts, dropped pieces), median of three to drop strays.
function fixAt(t) {
  const f = state.vod.fixes;
  if (!f.length) return 0;
  const sm = f.map((p, i) => {
    const near = [f[i - 1], p, f[i + 1]].filter(Boolean).map((q) => q[1]).sort((a, b) => a - b);
    return [p[0], near[Math.floor(near.length / 2)]];
  });
  if (t <= sm[0][0]) return sm[0][1];
  for (let i = 1; i < sm.length; i++) {
    if (t <= sm[i][0]) {
      const [t0, a] = sm[i - 1], [t1, b] = sm[i];
      return a + ((b - a) * (t - t0)) / (t1 - t0);
    }
  }
  return sm[sm.length - 1][1];
}
const wallAt = (t) => state.vod.start + t + fixAt(t) - state.delay;
const videoAt = (ts) => { // inverse of wallAt, two rounds are plenty
  let t = ts - state.vod.start + state.delay;
  t = ts - state.vod.start - fixAt(t) + state.delay;
  return t;
};

// ---------- data ----------
async function loadStatic() {
  const get = (path) => fetch(path).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${path}: ${r.status}`))));
  const [vods, index, names] = await Promise.all([get("data/vods.json"), get(HIST + "index.json"), get(HIST + "emote-names.json")]);
  state.vods = vods;
  state.kickRecs = await fetch("data/kick-vods.json").then((r) => (r.ok ? r.json() : [])).catch(() => []);
  readHistory(index, names);
}

// ---------- emotes and flairs as they were ----------
// The archive's history of destiny.gg's emotes.css, flairs.css and flairs.json, every version
// with the time it held, and when each word was an emote (scripts/emote_history.py mirrors it).
// Chat shows the versions in force at the moment being watched, switching when the replay
// crosses a change; a word is an emote only if it was one when the line was sent, so a removed
// emote typed later is plain text, as chat showed it. Before the history starts: its first versions.
const HIST = "data/emote-history/";
const hist = { files: {}, names: new Map(), first: 0, flairFile: null, flairMaps: new Map(), since: Infinity, until: -Infinity };
const unixOf = (iso) => (iso ? Date.parse(iso) / 1000 : Infinity);
function readHistory(index, names) {
  for (const [key, list] of Object.entries(index.files)) {
    hist.files[key] = list.map((v) => ({ from: unixOf(v.from), file: v.file })).sort((a, b) => a.from - b.from);
  }
  hist.first = Infinity;
  for (const [name, spans] of Object.entries(names)) {
    const list = spans.map(([a, b]) => [unixOf(a), unixOf(b)]);
    for (const [a] of list) hist.first = Math.min(hist.first, a);
    hist.names.set(name, list);
  }
  const words = [...hist.names.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  emoteRe = new RegExp(`^(${words.join("|")})(?::\\w+)*$`);
}
function inForce(key, ts) { // the version that held at ts (the first one, before any)
  const list = hist.files[key] || [];
  let pick = list[0] || null;
  for (const v of list) if (v.from <= ts) pick = v;
  return pick;
}
// The emote a chat word shows at ts, or null: the name has to have been an emote then.
function emoteAt(word, ts) {
  const m = emoteRe && emoteRe.exec(word);
  if (!m) return null;
  const t = Math.max(ts, hist.first);
  return hist.names.get(m[1]).some(([a, b]) => a <= t && t < b) ? m[1] : null;
}
// A new <link> loads beside the old one, which goes once it's in: no moment without emotes.
function swapStyle(id, href) {
  const old = $(id);
  if (old.getAttribute("href") === href) return;
  if (!old.getAttribute("href")) { old.setAttribute("href", href); return; }
  const next = old.cloneNode();
  next.removeAttribute("id");
  next.onload = next.onerror = () => { old.remove(); next.id = id; };
  next.setAttribute("href", href);
  old.after(next);
}
async function loadFlairs(file) {
  if (!hist.flairMaps.has(file)) {
    const list = await fetch(HIST + file).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    const map = new Map();
    for (const f of list) {
      // Image links in the export are relative to its root; lost ones keep the CDN's address.
      for (const im of f.image || []) if (im.url && !/^https?:/.test(im.url)) im.url = HIST + im.url;
      map.set(f.name, f);
    }
    hist.flairMaps.set(file, map);
  }
  if (hist.flairFile !== file || flairs === hist.flairMaps.get(file)) return;
  flairs = hist.flairMaps.get(file);
  state.last = null; // the next tick draws the last two minutes again, with these flairs
}
// Called as the replay plays; does anything only when ts leaves the span the current versions share.
function stylesAt(ts) {
  if (ts >= hist.since && ts < hist.until) return;
  const keys = ["emotes/emotes.css", "flairs/flairs.css", "flairs/flairs.json"];
  const picked = keys.map((k) => inForce(k, ts));
  hist.since = -Infinity; hist.until = Infinity;
  for (const k of keys) {
    for (const v of hist.files[k] || []) {
      if (v.from <= ts) hist.since = Math.max(hist.since, v.from);
      else { hist.until = Math.min(hist.until, v.from); break; }
    }
  }
  if (picked[0]) swapStyle("emote-css", HIST + picked[0].file);
  if (picked[1]) swapStyle("flair-css", HIST + picked[1].file);
  if (picked[2] && picked[2].file !== hist.flairFile) { hist.flairFile = picked[2].file; loadFlairs(picked[2].file); }
}

function piece(i) {
  if (state.pieces.has(i)) return state.pieces.get(i);
  const from = state.vod.start + i * PIECE, to = from + PIECE;
  const p = fetch(`${LOGS}?from=${iso(from)}&to=${iso(to)}`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then((body) => {
      const list = [];
      for (const [sec, msgs] of Object.entries(body)) {
        const ts = +sec;
        if (ts < from || ts >= to) continue;
        msgs.forEach((m, n) => list.push({
          ts, n, nick: m.username, text: m.message,
          flairs: (m.features || "").replace(/[{}[\]"]/g, "").split(",").filter(Boolean),
        }));
      }
      list.sort((a, b) => a.ts - b.ts || a.n - b.n);
      state.pieces.set(i, list);
      addToHeat(list);
      return list;
    })
    .catch((e) => { state.pieces.delete(i); throw e; });
  state.pieces.set(i, p);
  return p;
}
const pieceOf = (ts) => Math.floor((ts - state.vod.start) / PIECE);
const loaded = (i) => Array.isArray(state.pieces.get(i));

// Everything, one piece at a time, for the activity strip.
async function loadAll(gen) {
  const n = Math.ceil(state.vod.duration / PIECE) + 1;
  for (let i = 0; i < n && gen === state.loadGen; i++) {
    if (loaded(i)) continue;
    try { await piece(i); } catch { /* retried when playback reaches it */ }
    status();
    await new Promise((r) => setTimeout(r, 400));
  }
}

function between(a, b) { // messages with a < ts <= b, from loaded pieces
  const out = [];
  for (let i = pieceOf(a + 1); i <= pieceOf(b); i++) {
    const list = state.pieces.get(i);
    if (!Array.isArray(list)) continue;
    for (const m of list) if (m.ts > a && m.ts <= b) out.push(m);
  }
  return out;
}

// ---------- rendering ----------
// Lines are built the way destiny.gg's chat-gui builds them, so the site's emotes.css (which places
// emotes over the line above, pairs neighbours and dresses combos) styles them exactly as on the site:
//   li.msg-chat.msg-user.<flairs>[data-username] > span.features, a.user, span.ctrl, span.text > div.emote.NAME
//   li.msg-chat.msg-emote[data-combo][data-combo-group] > span.text > div.emote, span.chat-combo
function emoteEl(name) {
  const d = document.createElement("div");
  d.className = "emote " + name; d.title = name; d.textContent = name;
  d.setAttribute("role", "img"); d.setAttribute("aria-label", name);
  return d;
}
function renderText(text, ts) {
  const outer = document.createElement("span");
  outer.className = "text";
  let el = outer;
  if (text.startsWith(">")) { el = document.createElement("span"); el.className = "greentext"; outer.append(el); }
  for (const [i, word] of text.split(/(\s+)/).entries()) {
    if (i % 2) { el.append(word); continue; }
    const em = emoteAt(word, ts);
    if (em) el.append(emoteEl(em));
    else if (/^https?:\/\/\S+$/i.test(word)) {
      const a = document.createElement("a");
      a.className = "externallink"; a.href = word; a.textContent = word; a.target = "_blank"; a.rel = "noopener noreferrer nofollow";
      el.append(a);
    } else el.append(word);
  }
  return outer;
}
function timeEl(m, li) {
  const t = document.createElement("time");
  const vt = videoAt(m.ts);
  t.className = "time"; t.textContent = fmt(vt);
  t.title = "Copy a link to this message";
  t.onclick = () => copy(shareUrl(Math.ceil(vt), li.dataset.key), "Message link copied");
  return t;
}

function line(m) {
  const li = document.createElement("li");
  li.dataset.key = `${m.ts}-${m.nick}`;
  li.dataset.username = m.nick.toLowerCase();
  li.className = ["msg-chat", "msg-user", ...m.flairs.filter((f) => /^[\w-]+$/.test(f))].join(" ");
  li.append(timeEl(m, li));
  let color = null, best = Infinity;
  const features = document.createElement("span");
  features.className = "features";
  for (const name of m.flairs) {
    const f = flairs.get(name);
    if (!f) continue;
    if (f.color && f.priority < best) { best = f.priority; color = f.color; }
    if (!f.hidden && f.image && f.image[0]) {
      const img = new Image();
      img.src = f.image[0].url; img.alt = ""; img.title = f.label; img.className = "flair";
      features.append(img);
    }
  }
  const user = document.createElement("a");
  user.className = "user"; user.textContent = m.nick;
  if (color) user.style.color = color;
  const ctrl = document.createElement("span");
  ctrl.className = "ctrl"; ctrl.textContent = ": ";
  li.append(features, user, ctrl, renderText(m.text, m.ts));
  if (state.focus && li.dataset.key === state.focus) li.classList.add("hl");
  return li;
}

// Combos: the same lone emote from several messages in a row folds into one line that counts up,
// "N X HITS", then "C-C-C-COMBO" once a different message breaks it (as chat-gui does).
const loneEmote = (m) => { const w = m.text.trim(); return /\s/.test(w) ? null : emoteAt(w, m.ts); };
const comboGroup = (n) => (n >= 50 ? "x50" : n >= 30 ? "x30" : n >= 20 ? "x20" : n >= 10 ? "x10" : n >= 5 ? "x5" : "x2");
let combo = null, lastLone = null;
function drawCombo(c) {
  const g = comboGroup(c.count);
  c.li.className = "msg-chat msg-emote" + (c.li.classList.contains("hl") ? " hl" : "");
  c.li.dataset.combo = c.count; c.li.dataset.comboGroup = g;
  const text = document.createElement("span");
  text.className = "text"; text.append(emoteEl(c.emote));
  const tag = document.createElement("span");
  tag.className = `chat-combo ${g}${c.done ? " combo-complete" : ""}`;
  for (const [cls, t] of [["count", c.count], ["x", "X"], ["hit", "Hits"], ["combo", "C-C-C-COMBO"]]) {
    const i = document.createElement("i"); i.className = cls; i.textContent = t; tag.append(i);
  }
  c.li.replaceChildren(c.time, text, tag);
}
function endCombo() { if (combo && !combo.done) { combo.done = true; drawCombo(combo); } combo = null; }

function append(msgs, reset) {
  if (reset) { lines.textContent = ""; combo = null; lastLone = null; }
  const frag = document.createDocumentFragment();
  for (const m of msgs) {
    const lone = loneEmote(m);
    if (lone && combo && combo.emote === lone) { combo.count++; drawCombo(combo); continue; }
    if (lone && lastLone && lastLone.emote === lone) {
      combo = { emote: lone, li: lastLone.li, time: lastLone.li.querySelector("time"), count: 2, done: false };
      drawCombo(combo); lastLone = null; continue;
    }
    endCombo();
    const li = line(m);
    frag.append(li);
    lastLone = lone ? { emote: lone, li } : null;
  }
  lines.append(frag);
  if (pinned) while (lines.children.length > KEEP) lines.firstElementChild.remove();
  if (pinned) lines.scrollTop = lines.scrollHeight;
  const hl = state.focus && lines.querySelector("li.hl");
  if (reset && hl) { hl.scrollIntoView({ block: "center" }); pinned = false; $("resume").hidden = lines.hidden; }
}

const lines = $("lines");
let pinned = true;
lines.addEventListener("scroll", () => {
  pinned = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40;
  $("resume").hidden = pinned;
});
$("resume").onclick = () => { pinned = true; lines.scrollTop = lines.scrollHeight; $("resume").hidden = true; };


function note(text) {
  const li = document.createElement("li");
  li.className = "note"; li.textContent = text;
  lines.append(li);
}

async function tick() {
  if (!state.ready || !state.vod) return;
  const t = state.player.getCurrentTime() || 0;
  if (!state.vod.start || !state.vod.duration) { drawDisplay(t); return; } // a pasted video still waiting for its start time
  const now = wallAt(t);
  stylesAt(now);
  const jumped = state.last === null || now < state.last - 1 || now > state.last + 60;
  const need = jumped ? [pieceOf(now - 120), pieceOf(now)] : [pieceOf(now)];
  const missing = need.filter((i) => i >= 0 && !loaded(i));
  if (missing.length) {
    if (missing.some((i) => !state.pieces.has(i))) {
      lines.textContent = ""; note("Loading chat…");
      for (const i of missing) piece(i).catch(() => note("Couldn't load chat for this part. Retrying when you seek."));
    }
    state.last = null;
  } else if (state.last === null || now < state.last - 1 || now > state.last + 60) {
    append(between(now - 120, now).slice(-150), true); // jumped: show what came just before
    state.last = now;
  } else if (now > state.last) {
    append(between(state.last, now), false);
    state.last = now;
  }
  drawHeat(t);
  drawDisplay(t);
  chapterTick(t);
  savePosition(t);
  followUrl(t);
  if (state.vod.kick) kickTick(t);
}

// The address bar follows playback (each whole second, replacing rather than adding history),
// so a refresh or a copied address resumes here. A message link's m= stays until the
// video moves on from where it opened.
let urlSecond = -1, urlMsg = null, urlVod = null;
function followUrl(t) {
  if (urlVod !== state.vod) { urlVod = state.vod; urlMsg = state.focus; urlSecond = -1; }
  const s = Math.floor(t);
  if (s === urlSecond) return;
  if (urlSecond >= 0) urlMsg = null; // it played on or was moved: the moment is the link now
  urlSecond = s;
  history.replaceState(null, "", shareUrl(s, urlMsg));
}

// Where each tape was left, in this browser only, for the shelf's reels and its resume links.
let lastSave = 0;
function savePosition(t) {
  if (!playing() || Date.now() - lastSave < 5000) return;
  lastSave = Date.now();
  try {
    const all = JSON.parse(localStorage.getItem("dvr:positions") || "{}");
    all[state.vod.id] = { t: Math.floor(t), at: Date.now() };
    localStorage.setItem("dvr:positions", JSON.stringify(all));
  } catch { /* storage off: nothing to remember */ }
}

// ---------- activity strip ----------
const heat = $("heat");
function addToHeat(list) {
  for (const m of list) {
    const k = Math.floor(videoAt(m.ts) / 60);
    if (k >= 0 && k < state.minutes.length) state.minutes[k]++;
  }
}
const HEAT_PITCH = 3, HEAT_ROWS = 8;
function drawHeat(t) {
  const d = state.vod.duration, mins = state.minutes;
  const width = Math.max(1, Math.floor(heat.parentElement.clientWidth / HEAT_PITCH));
  const per = d / width, level = new Array(width).fill(0), marks = new Set();
  for (let x = 0; x < width; x++) {
    const a = Math.floor((x * per) / 60), b = Math.max(a + 1, Math.ceil(((x + 1) * per) / 60));
    for (let k = a; k < b && k < mins.length; k++) level[x] = Math.max(level[x], mins[k]);
  }
  const max = Math.max(1, ...level);
  for (const [c] of state.vod.chapters) marks.add(Math.floor(c / per));
  const head = Math.floor(t / per);
  const skipped = state.vod.chapters.length ? level.map((_, x) => { const i = chapterAt((x + 0.5) * per); return i < 0 ? "" : isSkipped(i) ? "skip" : isFast(i) ? "fast" : ""; }) : [];
  paintDots(heat, HEAT_ROWS, HEAT_PITCH, (x, y) => {
    if (x === head) return VFD.head; // the playhead: red, the one dot that moves
    if (y === 0) return marks.has(x) ? VFD.mark : VFD.markDim; // chapter starts: white; the playhead is red
    const on = Math.ceil(Math.sqrt(level[x] / max) * (HEAT_ROWS - 1));
    return HEAT_ROWS - y <= on ? (skipped[x] === "skip" ? VFD.skip : skipped[x] === "fast" ? VFD.fast : VFD.lit) : VFD.dim; // chapters you skip: dimmer
  });
}
const stripTime = (e) => { const r = heat.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * state.vod.duration; };
$("strip").addEventListener("click", (e) => { if (state.ready) state.player.seekTo(snapTime(stripTime(e)), true); });
$("strip").addEventListener("mousemove", (e) => {
  if (!state.vod) return;
  const s = stripTime(e), tip = $("tip");
  const ch = state.vod.chapters.filter(([c]) => c <= s).pop();
  const n = state.minutes[Math.floor(s / 60)] || 0;
  const i = chapterAt(s);
  tip.textContent = `${fmt(s)} · ${n} msgs/min${ch ? " · " + ch[1] : ""}${i >= 0 && isSkipped(i) ? " · SKIPPED" : i >= 0 && isFast(i) ? " · FAST" : ""}`;
  tip.style.left = Math.min(Math.max((e.clientX - heat.getBoundingClientRect().left) / pageZoom(), 140), heat.clientWidth - 140) + "px";
  tip.hidden = false;
});
$("strip").addEventListener("mouseleave", () => ($("tip").hidden = true));

// ---------- links, controls ----------
function shareUrl(t, msg) {
  const u = new URL(location.href);
  u.search = "";
  if (state.vod.kick) { // a Kick recording travels as its playlist, go-live time and title
    u.searchParams.set("kick", state.vod.kick);
    if (state.vod.title) u.searchParams.set("title", state.vod.title);
    if (state.vod.expGiven) u.searchParams.set("exp", state.vod.exp); // when Kick deletes it, if the link said
  } else u.searchParams.set("v", state.vod.id);
  u.searchParams.set("t", linkTime(t));
  if (state.vod.custom && state.vod.start && state.vod.startFrom !== "kick-path") u.searchParams.set("start", state.vod.start); // so shared links keep a typed start time
  if (msg) u.searchParams.set("m", msg);
  return u.toString();
}
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); flash(done); osd(done.toUpperCase()); } catch { prompt("Copy this link:", text); }
}
let flashTimer, flashing = false;
function flash(text) {
  flashing = true; $("status").textContent = text.toUpperCase();
  clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashing = false; status(); }, 2000);
}
function status() {
  if (!state.vod || flashing) return;
  const el = $("status");
  if (state.vod.custom) {
    const from = { youtube: "FROM YOUTUBE", kick: "FROM KICK", "kick-path": "FROM THE KICK LINK, TO THE MINUTE · SYNC WITH FIND" }[state.vod.startFrom] || "SET BY HAND";
    const gone = state.vod.kick ? kickExpiry(state.vod) : "";
    el.textContent = state.vod.start ? `STARTED ${stamp(state.vod.start)} · ${from}${gone ? " · " + gone : ""}` : "WAITING FOR A START TIME";
    const b = document.createElement("button");
    b.type = "button"; b.className = "change"; b.textContent = state.vod.start ? "CHANGE" : "SET";
    b.onclick = askStart;
    el.append(" ", b);
    if (!state.vod.start) return;
  } else {
    // Kick's own copy is timed by Kick whatever the upload's timing: chat follows its go-live exactly.
    el.textContent = state.vod.viaKick ? `${state.vod.date} · PLAYING KICK'S COPY, TIMED BY KICK · ${kickExpiry({ exp: state.vod.viaKick.expires })}`
      : `${state.vod.date} · ${({ kick: "TIMED BY KICK", screen: "TIMED FROM ON-SCREEN CHAT", live: "ROUGH TIMING FROM !LIVE · SYNC WITH FIND OR − +" })[state.vod.source] || "TIMED FROM CHAT"}`;
  }
}
const pad2 = (n) => String(n).padStart(2, "0");
// Times shown in the zone picked on the guide (the browser's own when none is).
const stamp = (u) => { const p = zoneParts(u, prefZone()); return `${p.y}-${pad2(p.m)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}`; };
// Chat sync: a viewer's own offset, in whole seconds (positive = chat later). Remembered per
// stream in this browser (timing is off by a different amount on each stream), never put in
// links. Each change shows on the dot matrix for a moment.
const delays = (() => { try { return JSON.parse(localStorage.getItem("dvr:delays") || "{}"); } catch { return {}; } })();
function setDelay(d, announce = true) {
  state.delay = d; state.last = null; resetHeat();
  const s = `${d > 0 ? "+" : ""}${d}`;
  $("delay-val").textContent = s + "s";
  $("delay-val").classList.toggle("off", d !== 0);
  $("delay-read").textContent = d ? `CHAT ${s}S` : "";
  if (state.vod && announce) {
    if (d) delays[state.vod.id] = d; else delete delays[state.vod.id];
    try { localStorage.setItem("dvr:delays", JSON.stringify(delays)); } catch { /* fine */ }
  }
  if (announce) osd(d === 0 ? "CHAT IN SYNC" : `CHAT ${s}S · ${d > 0 ? "LATER" : "EARLIER"}`);
}
// The on-screen display: a short amber message over the chapter title, like a VCR's.
let osdText = null, osdUntil = 0;
function osd(text) {
  osdText = text; osdUntil = Date.now() + 1500;
  if (state.vod) drawDisplay(state.ready ? state.player.getCurrentTime() || 0 : 0);
}
// A key lights up when it's pressed, by mouse or keyboard.
function press(id) {
  const b = $(id);
  b.classList.add("hit");
  clearTimeout(b._hit); b._hit = setTimeout(() => b.classList.remove("hit"), 160);
}
const playing = () => state.ready && state.player.getPlayerState() === 1;
const toggle = () => state.ready && (playing() ? state.player.pauseVideo() : state.player.playVideo());
const skip = (s) => state.ready && state.player.seekTo(Math.max(0, state.player.getCurrentTime() + s), true);
$("back").innerHTML = icon("back") + "10"; $("fwd").innerHTML = "10" + icon("fwd");
$("delay-down").innerHTML = icon("minus"); $("delay-up").innerHTML = icon("plus");
$("copy").insertAdjacentHTML("afterbegin", icon("link"));
$("back").onclick = () => skip(-10); $("fwd").onclick = () => skip(10); $("play").onclick = toggle;
const earlier = () => { press("delay-down"); setDelay(state.delay - 1); };
const later = () => { press("delay-up"); setDelay(state.delay + 1); };
const inSync = () => { press("delay-val"); setDelay(0); };
$("delay-down").onclick = earlier; $("delay-up").onclick = later; $("delay-val").onclick = inSync;
$("copy").onclick = () => state.ready && copy(shareUrl(state.player.getCurrentTime()), "Link copied");
$("vod").onchange = () => open($("vod").value, 0, null);
// The wordmark goes back to the overview at the moment playing here (its clock view).
const brand = $("brand");
function overviewHref() {
  if (!state.vod || !state.vod.start) return "./";
  const t = state.ready ? state.player.getCurrentTime() || 0 : 0;
  return `./?view=clock&at=${Math.floor(state.vod.start + t)}`;
}
for (const ev of ["pointerdown", "focus", "click", "contextmenu"]) brand.addEventListener(ev, () => { brand.href = overviewHref(); });

// Chapters: the skip keys show only when the tape has chapters (the list is beside chat).
function fillChapters() {
  $("ch-prev").hidden = $("ch-next").hidden = !state.vod.chapters.length;
}
// Chapter skip: back goes to the start of this chapter, or to the one before when within
// 3 s of its start (like a CD player); forward goes to the next chapter's start.
function chapterJump(dir) {
  const ch = state.vod && state.vod.chapters;
  if (!state.ready || !ch || !ch.length) return;
  const t = state.player.getCurrentTime() || 0;
  let i = -1;
  ch.forEach(([c], j) => { if (c <= t + 0.5) i = j; });
  press(dir < 0 ? "ch-prev" : "ch-next");
  if (dir > 0 && i + 1 >= ch.length) { osd("LAST CHAPTER"); return; }
  const to = dir > 0 ? ch[i + 1][0] : i >= 0 && t - ch[i][0] > 3 ? ch[i][0] : ch[Math.max(0, i - 1)][0];
  state.player.seekTo(to, true);
}
$("ch-prev").innerHTML = icon("prev"); $("ch-next").innerHTML = icon("next");
$("ch-prev").onclick = () => chapterJump(-1); $("ch-next").onclick = () => chapterJump(1);

// Right click: the same key, further. Back/forward 60 s, chat sync 5 s, the link without a time,
// and the chapter keys go to the previous or next stream.
function alt(id, fn) {
  $(id).addEventListener("contextmenu", (e) => { e.preventDefault(); if (!state.ready) return; press(id); fn(); });
}
alt("back", () => skip(-60)); alt("fwd", () => skip(60));
alt("delay-down", () => setDelay(state.delay - 5)); alt("delay-up", () => setDelay(state.delay + 5));
alt("copy", () => { const u = new URL(shareUrl(0)); u.searchParams.delete("t"); copy(u.toString(), "Link to the stream copied"); });
function stream(dir) { // dir 1: the next (newer) stream; the list is newest first
  const i = state.vods.findIndex((v) => v.id === state.vod.id);
  const v = i < 0 ? null : state.vods[i - dir];
  if (v) { osd(dir > 0 ? "NEXT STREAM" : "PREVIOUS STREAM"); open(v.id, 0, null); } else osd(dir > 0 ? "NEWEST STREAM" : "OLDEST STREAM");
}
alt("ch-prev", () => stream(-1)); alt("ch-next", () => stream(1));

// The display: mode, counter, and the chapter (or the tape's title) on the dot matrix.
const counter = new Matrix($("counter"), 3, "right"), title = new Matrix($("title"), 3);
let shownMode = null;
function drawDisplay(t) {
  const ps = state.ready ? state.player.getPlayerState() : -1;
  const mode = ps === 1 ? "play" : ps === 3 || ps === -1 ? "load" : "pause";
  if (mode !== shownMode) {
    shownMode = mode;
    $("mode").innerHTML = icon(mode) + (mode === "play" ? "PLAY" : mode === "load" ? "LOAD" : "PAUSE");
    $("play").innerHTML = icon(mode === "play" ? "pause" : "play");
  }
  counter.set(fmt(t));
  const ch = state.vod.chapters.filter(([c]) => c <= t).pop();
  if (Date.now() < osdUntil) title.set(osdText, VFD.amber);
  else title.set(ch ? ch[1] : state.vod.title.replace(/^\d{4}[- ]\d\d[- ]\d\d\s+(destiny\s+)?/i, ""));
}

// Full screen: the player, the deck and chat together, so the keys below keep working
// (YouTube's own full screen takes only its frame).
function fullScreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.querySelector("main").requestFullscreen().catch(() => {});
}
$("full").innerHTML = icon("full");
$("full").onclick = fullScreen;
// Keys stay with the page. A click in the video moves focus into YouTube's frame, where neither
// these keys nor YouTube's speed keys reach (the embed has none), so focus comes straight back.
window.addEventListener("blur", () => setTimeout(() => {
  const a = document.activeElement;
  if (a && a.tagName === "IFRAME" && a.closest("#player-wrap")) a.blur();
}, 0));

document.addEventListener("keydown", (e) => {
  if (!state.ready || e.target.closest("select, input, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest("button") && (e.key === " " || e.key === "Enter")) return;
  const keys = {
    " ": () => { press("play"); toggle(); }, k: () => { press("play"); toggle(); },
    j: () => { press("back"); skip(-10); }, l: () => { press("fwd"); skip(10); },
    ArrowLeft: () => (e.shiftKey ? chapterJump(-1) : skip(-5)), ArrowRight: () => (e.shiftKey ? chapterJump(1) : skip(5)),
    ">": () => stepRate(1), "<": () => stepRate(-1),
    "[": earlier, "]": later, "\\": inSync,
    c: () => $("copy").click(),
    s: () => { if (!$("shot").hidden) { press("shot"); shot(false); } },
    f: () => { press("full"); fullScreen(); },
    m: () => { if (state.player.isMuted()) { state.player.unMute(); osd("SOUND ON"); } else { state.player.mute(); osd("MUTED"); } },
  };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});

function resetHeat() {
  if (!state.vod) return;
  state.minutes = new Array(Math.ceil(state.vod.duration / 60)).fill(0);
  for (const list of state.pieces.values()) if (Array.isArray(list)) addToHeat(list);
}

// Chat for the current tape: from where the video is now, then the rest in the background.
function beginChat(t) {
  state.pieces = new Map(); state.last = null; state.loadGen++;
  resetHeat();
  if (state.vod.start < 1654041600) note("vyneer.me's chat logs start in 2022, so there may be no chat for this stream.");
  piece(pieceOf(wallAt(t || 0))).finally(() => loadAll(state.loadGen));
  if (state.vod.kick) kickOpened(state.vod); // its start may be known only now
  status();
}

function open(id, t, msg, start, kick) {
  let vod = state.vods.find((v) => v.id === id);
  // One of Destiny's streams that Kick still has plays from Kick's copy, unless SOURCE says YouTube.
  const rec = !kick && vod ? destinyRecording(vod) : null, viaKick = !!rec && sourcePref() === "kick";
  // A Kick recording plays in its own <video> (kick.js); changing between that and YouTube's player reloads the page.
  if (state.player && !kick && (state.player.isKick || viaKick)) { location.href = `watch.html?v=${encodeURIComponent(id)}${t ? "&t=" + linkTime(t) : ""}`; return; }
  if (kick) {
    vod = { id, custom: true, kick: kick.src, title: kick.title || "Kick VOD", date: "", start: start || kickPathStart(kick.src),
      startFrom: start ? "kick" : "kick-path", duration: 0, fixes: [], chapters: [], source: "manual", exp: kick.exp, expGiven: !!kick.exp };
    const o = document.createElement("option");
    o.value = id; o.textContent = `Kick: ${vod.title}`; $("vod").prepend(o);
  } else if (!vod) {
    // Not in the index: any YouTube video. Its start time comes from the link (&start=) or the viewer.
    vod = { id, custom: true, title: "", date: "", start: start || null, duration: 0, fixes: [], chapters: [], source: "manual" };
    if (!$("vod").querySelector(`option[value="${id}"]`)) {
      const o = document.createElement("option");
      o.value = id; o.textContent = "Pasted video"; $("vod").prepend(o);
    }
  }
  vod.viaKick = viaKick ? rec : null;
  sourceKey(rec, viaKick);
  state.vod = vod; state.focus = msg; state.pieces = new Map(); state.last = null;
  setDelay(delays[id] || 0, false);
  $("vod").value = id;
  fillChapters();
  chaptersOpened();
  resetHeat();
  history.replaceState(null, "", shareUrl(t || 0, msg));
  const ready = () => { state.ready = true; if (vod.custom) fillPasted(t); };
  const events = {
    onReady: ready,
    onStateChange: (e) => onPlayerState(e.data),
    onPlaybackRateChange: (e) => rateChanged(e.data),
    onError: (e) => {
      lines.textContent = "";
      note(vod.viaKick ? `Kick's copy of this stream won't play here (${e.data}). Press SOURCE (KICK) under the video to play the YouTube upload.`
        : vod.kick ? `This Kick video won't play here (${e.data}): Kick may have removed it or changed how its videos load.`
        : `YouTube won't play this video here (error ${e.data}): it may be removed, private, or not allowed in embeds.`);
    },
  };
  if (vod.kick) {
    state.player = new KickPlayer("player", { src: vod.kick, start: t || 0, title: vod.title, author: "Kick", events });
    kickQuality(state.player);
    kickOpened(vod);
    kickEmbeds(vod);
  }
  else if (viaKick) {
    state.player = new KickPlayer("player", { src: rec.src, start: t || 0, title: vod.title, author: "Kick", events, map: kickMap(vod, rec) });
    kickQuality(state.player);
    kickTools();
  }
  else if (state.player && state.ready) { state.player.loadVideoById({ videoId: id, startSeconds: t || 0 }); if (vod.custom) fillPasted(t); }
  else state.player = new YT.Player("player", { videoId: id, playerVars: { start: Math.floor(t || 0), rel: 0, playsinline: 1 }, events });
  if (vod.custom) { status(); return; }
  beginChat(t);
}

// A pasted video: its title and length come from the player once it has them.
function fillPasted(t) {
  const vod = state.vod;
  const d = state.player.getDuration && state.player.getDuration();
  if (!d) { setTimeout(() => state.vod === vod && fillPasted(t), 400); return; }
  const data = state.player.getVideoData ? state.player.getVideoData() : {};
  vod.duration = Math.floor(d); vod.title = data.title || vod.id; vod.author = data.author || "";
  const o = $("vod").querySelector(`option[value="${vod.id}"]`);
  if (o) o.textContent = `${vod.kick ? "Kick" : "Pasted"}: ${vod.title}`;
  if (vod.start) { beginChat(t); return; }
  resetHeat();
  lookupStart(vod).then((start) => {
    if (state.vod !== vod) return;
    if (!start) { askStart(); return; }
    vod.start = start; vod.startFrom = "youtube";
    history.replaceState(null, "", shareUrl(state.player.getCurrentTime() || t || 0, state.focus));
    beginChat(state.player.getCurrentTime() || t || 0);
  });
}

// When a pasted YouTube livestream went live, from the YouTube Data API (key restricted to this
// site, written in at deploy). Remembered per browser; shared links carry it as &start= anyway.
async function lookupStart(vod) {
  const key = `dvr:yt:${vod.id}`;
  try { const hit = JSON.parse(localStorage.getItem(key) || "null"); if (hit) return hit.start; } catch { /* no storage */ }
  if (!window.DVR_YT_KEY) return null;
  try {
    // The key is restricted to strawwaffle.dev/dgg-dvr/*, so the full page address must go as referrer
    // (by default browsers send only the origin to other sites).
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(vod.id)}&key=${window.DVR_YT_KEY}`,
      { referrerPolicy: "no-referrer-when-downgrade" });
    if (!r.ok) return null; // quota used up or blocked: the viewer types it instead
    const live = (await r.json()).items?.[0]?.liveStreamingDetails;
    const start = live && live.actualStartTime ? Math.floor(Date.parse(live.actualStartTime) / 1000) : null;
    if (start) try { localStorage.setItem(key, JSON.stringify({ start })); } catch { /* fine */ }
    return start;
  } catch { return null; }
}

// Asks when the pasted stream went live, in the viewer's time zone.
function askStart() {
  const vod = state.vod, dlg = $("when"), at = $("when-at");
  const omni = /omnibased/i.test(vod.author || "") || /^\d{4}[- ]\d\d[- ]\d\d\s+destiny\b/i.test(vod.title); // OmniBased titles: "2026-12-01 destiny …"
  const titled = (vod.title.match(/^(\d{4})[- ](\d\d)[- ](\d\d)/) || []);
  $("when-note").textContent = omni
    ? "This OmniBased upload isn't in the guide yet, and its upload time is hours after the stream. The stream's date is in its title; enter when it went live."
    : "DGG DVR doesn't know when this stream went live. YouTube shows the date under the video (\"Streamed live on …\"). Enter the time it started; the DELAY buttons fine-tune it after.";
  $("when-tz").textContent = `Time zone: ${zoneName(prefZone())}${prefZone() ? " (picked on the guide)" : ""}`;
  if (vod.start) { const p = zoneParts(vod.start, prefZone()); at.value = `${stamp(vod.start).replace(" ", "T")}:${pad2(p.s)}`; }
  else if (titled[1]) at.value = `${titled[1]}-${titled[2]}-${titled[3]}T12:00:00`;
  dlg.showModal();
  at.focus();
}
$("when-cancel").onclick = () => $("when").close();
$("when-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const m = $("when-at").value.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?/);
  if (!m) return;
  $("when").close();
  state.vod.start = zoneTime(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0), prefZone()); // read in the chosen zone
  state.vod.startFrom = "hand";
  const t = state.ready ? state.player.getCurrentTime() : 0;
  history.replaceState(null, "", shareUrl(t, null));
  beginChat(t);
});
pasteBox($("paste-form"), $("paste"));

window.onYouTubeIframeAPIReady = async () => {
  await loadStatic();
  for (const v of state.vods) {
    const o = document.createElement("option");
    o.value = v.id; o.textContent = v.title;
    $("vod").append(o);
  }
  const q = new URLSearchParams(location.search);
  const msg = q.get("m");
  let t = parseTime(q.get("t"));
  const kickSrc = isKickPlaylist(q.get("kick")) ? q.get("kick") : null;
  const exp = /^\d{9,11}$/.test(q.get("exp") || "") ? +q.get("exp") : null; // when Kick deletes the recording
  const kick = kickSrc && { src: kickSrc, title: (q.get("title") || "").slice(0, 200), exp };
  const id = kick ? kickId(kickSrc) : q.get("v") || state.vods[0].id;
  const start = /^\d{9,11}$/.test(q.get("start") || "") ? +q.get("start") : null;
  if (t === null && msg) {
    state.vod = state.vods.find((v) => v.id === id) || (start && { start, fixes: [] });
    setDelay(delays[id] || 0, false); // this stream's own sync, for where its message is
    if (state.vod) t = Math.ceil(videoAt(+msg.split("-")[0]));
  }
  try { localStorage.removeItem("dvr:delay"); } catch { /* fine */ } // one offset for every stream, before Dec 2026
  open(id, t || 0, msg, start, kick);
  setInterval(tick, 250);
};
