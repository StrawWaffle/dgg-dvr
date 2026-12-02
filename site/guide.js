"use strict";
// The guide: every stream's Last Week on Destiny breakdown laid out on one page.
// Boring mode (the default): every stream as a thumbnail, newest first.
// Clock view: one row per day in the viewer's time zone, 00:00 to 24:00, with what chat
// watched in between (mitchdev.net). Stream view: one row per stream, from its start.

const KINDS = [
  ["Watching", "#5f9ea0", /^(watching|ipad|meme|media)/i],
  ["Links", "#c8794a", /^(clicking links|links|r\/lsf|reddit)/i],
  ["Talking", "#6fbf8e", /^(talking w|convo w|call-ins|call ins)/i],
  ["Event", "#d9b44a", /^(events?|debate)/i],
  ["Gaming", "#8fb34a", /^"?gaming/i],
  ["Reading", "#9a86c8", /^(research|reading)/i],
  ["Slop", "#c46a8c", /slop/i],
  ["Chatting", "#8a9098", /^(chatting|tangent|\?\?\?)/i],
  ["AFK", "#4a4e55", /^afk/i],
  ["Other", "#b0a57f", /./],
];
const DAY = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTH = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const $ = (id) => document.getElementById(id);
const guide = $("guide"), tip = $("gtip");

const prefs = (() => { try { return JSON.parse(localStorage.getItem("dvr:guide") || "{}"); } catch { return {}; } })();
const state = {
  vods: [], embeds: [], positions: {},
  view: ["clock", "stream"].includes(prefs.view) ? prefs.view : "list",
  showEmbeds: prefs.embeds !== false,
  tz: prefs.tz || "", // "" = the browser's own zone
  kind: null, query: "", rows: [], sel: -1,
};
const savePrefs = () => { try { localStorage.setItem("dvr:guide", JSON.stringify({ view: state.view, embeds: state.showEmbeds, tz: state.tz })); } catch { /* fine */ } };

const pad = (n) => String(n).padStart(2, "0");
const hms = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const hm = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}`; };
const clock = (u) => { const p = zoneParts(u, state.tz); return `${pad(p.h)}:${pad(p.mi)}`; };
const dayLabel = (p) => `${DAY[p.dow]} ${pad(p.m)}/${pad(p.d)}`;
const linkTime = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + "h" : "") + (h || m ? m + "m" : "") + (s % 60) + "s"; };
const watchUrl = (id, t) => `watch.html?v=${encodeURIComponent(id)}${t > 1 ? "&t=" + linkTime(t) : ""}`;
const cleanTitle = (t) => t.replace(/^\d{4}[- ]\d\d[- ]\d\d\s+(destiny\s+)?/i, "") || t;
const kindOf = (label) => {
  const p = (label.match(/^([^:]{1,30}):/) || [, ""])[1].trim();
  return KINDS.findIndex((k) => k[2].test(p));
};

// A stream as segments [start, end) in seconds of video, each with its kind and text.
function segments(v) {
  if (!v.chapters.length) return [{ a: 0, e: v.duration, kind: -1, text: cleanTitle(v.title) }];
  return v.chapters.map(([t, label], i) => ({
    a: t, e: i + 1 < v.chapters.length ? v.chapters[i + 1][0] : v.duration,
    kind: kindOf(label), text: label,
  })).filter((s) => s.e > s.a);
}

function matches(s, v) {
  if (state.kind !== null && s.kind !== state.kind) return false;
  if (state.query && !s.text.toLowerCase().includes(state.query) && !v.title.toLowerCase().includes(state.query)) return false;
  return true;
}

// ---------- rows ----------
function streamRows() {
  const span = Math.max(12, Math.ceil(Math.max(...state.vods.map((v) => v.duration)) / 7200) * 2) * 3600;
  const rows = [];
  for (const v of state.vods) {
    const p = zoneParts(v.start, state.tz);
    rows.push({
      month: p.y * 12 + p.m - 1, y: p.y, m: p.m, label: dayLabel(p), weekend: p.dow === 0 || p.dow === 6,
      sub: `${hm(v.duration)} ${cleanTitle(v.title)}`, span, vods: [v],
      blocks: segments(v).map((s) => ({ ...s, x: s.a, w: s.e - s.a, v, at: s.a })),
      marks: state.positions[v.id] ? [state.positions[v.id].t] : [],
    });
  }
  return { rows, span, ticks: Array.from({ length: span / 7200 + 1 }, (_, i) => [i * 7200, `${i * 2}h`]) };
}

function clockRows() {
  const span = 86400, rows = [];
  if (!state.vods.length) return { rows, span, ticks: [] };
  const newest = Math.max(Date.now() / 1000, ...state.vods.map((v) => v.start + v.duration));
  const oldest = Math.min(...state.vods.map((v) => v.start));
  // Days in the chosen zone, newest first; each runs from its local midnight to the next (23 or 25 h across DST).
  const top = zoneParts(newest, state.tz), bottom = zoneParts(oldest, state.tz);
  const firstDay = Date.UTC(bottom.y, bottom.m - 1, bottom.d);
  const streams = state.vods.map((v) => [v.start, v.start + v.duration, v]);
  for (let day = Date.UTC(top.y, top.m - 1, top.d); day >= firstDay; day -= 86400000) {
    const cal = new Date(day), y = cal.getUTCFullYear(), m = cal.getUTCMonth() + 1, dd = cal.getUTCDate();
    const d0 = zoneTime(y, m, dd, 0, 0, 0, state.tz);
    const next = new Date(day + 86400000);
    const d1 = zoneTime(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, 0, state.tz);
    const blocks = [], vods = [], marks = [], cover = [];
    for (const [s0, s1, v] of streams) {
      if (s1 <= d0 || s0 >= d1) continue;
      vods.push(v); cover.push([s0, s1]);
      for (const s of segments(v)) {
        const a = Math.max(s0 + s.a, d0), e = Math.min(s0 + s.e, d1);
        if (e > a) blocks.push({ ...s, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, v, at: a - s0, abs: a });
      }
      const p = state.positions[v.id];
      if (p && s0 + p.t >= d0 && s0 + p.t < d1) marks.push((s0 + p.t - d0) / (d1 - d0) * span);
    }
    if (state.showEmbeds) {
      for (const [a0, e0, platform, name] of state.embeds) {
        if (e0 <= d0 || a0 >= d1) continue;
        // Only the parts no stream covers.
        let pieces = [[Math.max(a0, d0), Math.min(e0, d1)]];
        for (const [c0, c1] of cover) pieces = pieces.flatMap(([a, e]) => [[a, Math.min(e, c0)], [Math.max(a, c1), e]]).filter(([a, e]) => e - a >= 300);
        for (const [a, e] of pieces) blocks.push({ emb: true, platform, text: name, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, abs: a, end: e });
      }
    }
    const dow = cal.getUTCDay();
    rows.push({
      month: y * 12 + m - 1, y, m, label: dayLabel({ dow, m, d: dd }),
      weekend: dow === 0 || dow === 6, span, vods, blocks, marks,
      now: Date.now() / 1000 >= d0 && Date.now() / 1000 < d1 ? (Date.now() / 1000 - d0) / (d1 - d0) * span : null,
    });
  }
  return { rows, span, ticks: Array.from({ length: 9 }, (_, i) => [i * 10800, `${pad(i * 3 % 24)}:00`]) };
}

// ---------- drawing ----------
const PLATFORM = { kick: "K", youtube: "YT", twitch: "TTV", rumble: "R", angelthump: "AT", facebook: "FB", vimeo: "V" };
function renderGuide() {
  const { rows, span, ticks } = state.view === "clock" ? clockRows() : streamRows();
  state.rows = rows;
  $("ticks").innerHTML = ticks.map(([t, l]) => `<span style="left:${t / span * 100}%">${l}</span>`).join("");
  guide.style.setProperty("--tick", `calc(100% / ${ticks.length - 1})`);
  const frag = document.createDocumentFragment();
  let month = null, shown = 0;
  rows.forEach((r, i) => {
    if (r.month !== month) {
      month = r.month;
      const h = document.createElement("div");
      h.className = "month"; h.textContent = `${MONTH[r.m - 1]} ${r.y}`;
      frag.append(h);
    }
    const row = document.createElement("div");
    row.className = "row"; row.dataset.i = i;
    const who = document.createElement("div");
    who.className = "who";
    const d = document.createElement("span");
    d.className = "d" + (r.weekend ? " wk" : ""); d.textContent = r.label;
    who.append(d);
    if (r.sub) { const t = document.createElement("span"); t.className = "t"; t.textContent = r.sub; who.append(t); }
    const track = document.createElement("div");
    track.className = "track";
    let any = false;
    for (const b of r.blocks) {
      const el = document.createElement(b.emb ? "span" : "a");
      el.className = "blk" + (b.emb ? " emb" : b.kind < 0 ? " plain" : "");
      el.style.left = (b.x / span * 100) + "%";
      el.style.width = (b.w / span * 100) + "%";
      if (b.emb) {
        el.dataset.p = PLATFORM[b.platform] || b.platform;
        if (state.query || state.kind !== null) el.classList.add("dim");
      } else {
        el.style.background = b.kind >= 0 ? KINDS[b.kind][1] : "";
        el.href = watchUrl(b.v.id, b.at);
        const hit = matches(b, b.v);
        if (!hit) el.classList.add("dim"); else any = true;
      }
      if (b.w / span > 0.045) el.append(b.text.replace(/^[^:]{1,30}:\s*/, ""));
      el._b = b;
      track.append(el);
    }
    for (const m of r.marks) { const k = document.createElement("span"); k.className = "mark"; k.style.left = (m / span * 100) + "%"; track.append(k); }
    if (r.now !== null && r.now !== undefined) { const k = document.createElement("span"); k.className = "nowline"; k.style.left = (r.now / span * 100) + "%"; track.append(k); }
    if ((state.query || state.kind !== null) && !any) row.classList.add("off");
    if (i === state.sel) row.classList.add("sel");
    if (any || (!state.query && state.kind === null && r.vods.length)) shown += r.vods.length;
    row.append(who, track);
    frag.append(row);
  });
  guide.textContent = "";
  if (!rows.length) { const p = document.createElement("p"); p.className = "empty"; p.textContent = "No streams yet."; frag.append(p); }
  guide.append(frag);
  return shown;
}

// Boring mode: a grid of thumbnails by month. Search and the legend narrow it to the
// streams with a matching segment, and each tile then opens at that segment.
function renderList() {
  state.rows = [];
  const filtering = state.query || state.kind !== null;
  const frag = document.createDocumentFragment();
  let month = null, grid = null;
  for (const v of state.vods) {
    const segs = segments(v);
    const hit = filtering ? segs.find((s) => matches(s, v)) : null;
    if (filtering && !hit) continue;
    const p = zoneParts(v.start, state.tz);
    if (p.y * 12 + p.m !== month) {
      month = p.y * 12 + p.m;
      const h = document.createElement("div");
      h.className = "month"; h.textContent = `${MONTH[p.m - 1]} ${p.y}`;
      grid = document.createElement("div"); grid.className = "tiles";
      frag.append(h, grid);
    }
    const i = state.rows.length, pos = state.positions[v.id];
    state.rows.push({ vods: [v] });
    const a = document.createElement("a");
    a.className = "tile" + (i === state.sel ? " sel" : ""); a.dataset.i = i;
    a.href = watchUrl(v.id, hit ? hit.a : pos ? pos.t : 0);
    const strip = segs.map((s) => `<i style="width:${(s.e - s.a) / v.duration * 100}%;background:${s.kind >= 0 ? KINDS[s.kind][1] : "#2a3330"}"></i>`).join("");
    const prog = pos ? `<span class="prog" style="width:${Math.min(100, pos.t / v.duration * 100)}%"></span>` : "";
    a.innerHTML = `<div class="th"><img loading="lazy" alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg">`
      + `<span class="len">${hm(v.duration)}</span>${prog}<div class="strip">${strip}</div></div>`
      + `<div class="meta"><span class="d${p.dow === 0 || p.dow === 6 ? " wk" : ""}">${dayLabel(p)}</span> <span class="m">${clock(v.start)}</span></div>`
      + `<div class="ti"></div>`;
    a.querySelector(".ti").textContent = cleanTitle(v.title);
    if (hit) {
      const h = document.createElement("div");
      h.className = "hit"; h.textContent = `${hms(hit.a)} ${hit.text.replace(/^[^:]{1,30}:\s*/, "")}`;
      a.append(h);
    }
    grid.append(a);
  }
  guide.textContent = "";
  if (!state.rows.length) { const e = document.createElement("p"); e.className = "empty"; e.textContent = filtering ? "No streams match." : "No streams yet."; frag.append(e); }
  guide.append(frag);
  return state.rows.length;
}

function render() {
  document.body.dataset.view = state.view;
  const shown = state.view === "list" ? renderList() : renderGuide();
  const hours = Math.round(state.vods.reduce((n, v) => n + v.duration, 0) / 3600);
  $("count").textContent = state.query || state.kind !== null
    ? `${shown} OF ${state.vods.length} STREAMS MATCH`
    : `${state.vods.length} STREAMS · ${hours.toLocaleString("en")} H`;
  $("view-list").setAttribute("aria-pressed", state.view === "list");
  $("view-clock").setAttribute("aria-pressed", state.view === "clock");
  $("view-stream").setAttribute("aria-pressed", state.view === "stream");
  $("embeds").setAttribute("aria-pressed", state.showEmbeds && state.view === "clock");
  $("embeds").disabled = state.view !== "clock";
  $("legend-note").textContent = state.view === "list" ? "↑↓ ENTER" : "CLICK A SEGMENT TO PLAY FROM THERE · ↑↓ ENTER";
  [...$("legend").querySelectorAll("button")].forEach((b, i) => b.setAttribute("aria-pressed", state.kind === i));
}

// ---------- interaction ----------
function tipText(b) {
  const f = document.createDocumentFragment();
  const line = (cls, text) => { const s = document.createElement("div"); if (cls) s.className = cls; s.textContent = text; f.append(s); };
  if (b.emb) {
    line("k", `Top embed · ${b.platform} · ${b.text}`);
    line("m", `${clock(b.abs)}–${clock(b.end)} ${zoneShort()}, while Destiny was offline`);
  } else {
    const kind = b.kind >= 0 ? KINDS[b.kind][0] : "Stream";
    line("k", `${kind} · ${hms(b.a)}–${hms(b.e)}`);
    line("", b.text.replace(/^[^:]{1,30}:\s*/, ""));
    const p = zoneParts(b.v.start, state.tz);
    line("m", `${DAY[p.dow]} ${p.y}-${pad(p.m)}-${pad(p.d)} · started ${clock(b.v.start)} · ${cleanTitle(b.v.title)}`);
  }
  return f;
}
guide.addEventListener("mousemove", (e) => {
  const el = e.target.closest(".blk");
  if (!el) { tip.hidden = true; return; }
  tip.textContent = ""; tip.append(tipText(el._b)); tip.hidden = false;
  // Measure at the top-left, where it has its full width, then keep it inside the window.
  tip.style.left = "0px"; tip.style.top = "0px";
  const w = tip.offsetWidth, h = tip.offsetHeight, vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const x = e.clientX + 12 + w + 8 > vw ? e.clientX - w - 12 : e.clientX + 12;
  const y = e.clientY + 16 + h + 8 > vh ? e.clientY - h - 10 : e.clientY + 16;
  tip.style.left = Math.max(8, Math.min(x, vw - w - 8)) + "px";
  tip.style.top = Math.max(8, Math.min(y, vh - h - 8)) + "px";
});
guide.addEventListener("mouseleave", () => (tip.hidden = true));
guide.addEventListener("click", (e) => {
  const el = e.target.closest("a.blk");
  if (!el || el._b.kind >= 0) return;
  // No breakdown for this stream: start where it was clicked.
  e.preventDefault();
  const r = el.getBoundingClientRect(), b = el._b;
  location.href = watchUrl(b.v.id, b.at + (e.clientX - r.left) / r.width * b.w);
});

function select(i) {
  const rows = state.rows;
  if (!rows.length) return;
  state.sel = Math.max(0, Math.min(rows.length - 1, i));
  guide.querySelectorAll(".sel").forEach((r) => r.classList.remove("sel"));
  const row = guide.querySelector(`[data-i="${state.sel}"]`);
  if (row) { row.classList.add("sel"); row.scrollIntoView({ block: "nearest" }); }
}
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, select, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); select(state.sel + 1); }
  else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); select(state.sel - 1); }
  else if (e.key === "Enter" && state.sel >= 0) {
    const v = state.rows[state.sel].vods[0];
    if (v) location.href = watchUrl(v.id, state.positions[v.id] ? state.positions[v.id].t : 0);
  } else if (e.key === "/") { e.preventDefault(); $("search").focus(); }
});

// Time zone: the browser's own by default, or one the viewer picks.
const zoneShort = () => new Intl.DateTimeFormat("en-US", { timeZone: zoneName(state.tz), timeZoneName: "short" }).formatToParts(new Date()).find((x) => x.type === "timeZoneName").value;
(() => {
  const sel = $("tz"), { common, all } = zoneOptions();
  const opt = (value, text, parent) => { const o = document.createElement("option"); o.value = value; o.textContent = text; parent.append(o); };
  opt("", `Auto (${browserZone()})`, sel);
  const g1 = document.createElement("optgroup"); g1.label = "Common"; common.forEach(([z, n]) => opt(z, `${n} (${z})`, g1)); sel.append(g1);
  if (all.length) { const g2 = document.createElement("optgroup"); g2.label = "All zones"; all.forEach((z) => opt(z, z.replace(/_/g, " "), g2)); sel.append(g2); }
  if (state.tz && ![...sel.options].some((o) => o.value === state.tz)) opt(state.tz, state.tz, sel);
  sel.value = state.tz;
  sel.onchange = () => { state.tz = sel.value; savePrefs(); render(); };
})();
$("view-list").onclick = () => { state.view = "list"; state.sel = -1; savePrefs(); render(); };
$("view-clock").onclick = () => { state.view = "clock"; state.sel = -1; savePrefs(); render(); };
$("view-stream").onclick = () => { state.view = "stream"; state.sel = -1; savePrefs(); render(); };
$("embeds").onclick = () => { state.showEmbeds = !state.showEmbeds; savePrefs(); render(); };
let searchTimer;
$("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = $("search").value.trim().toLowerCase();
    const u = new URL(location.href);
    if (state.query) u.searchParams.set("q", $("search").value.trim()); else u.searchParams.delete("q");
    history.replaceState(null, "", u);
    render();
  }, 150);
});
KINDS.forEach(([name, color], i) => {
  const b = document.createElement("button");
  b.type = "button"; b.title = `Show only ${name}`;
  b.innerHTML = `<i style="background:${color}"></i>`;
  b.append(name.toUpperCase());
  b.onclick = () => { state.kind = state.kind === i ? null : i; render(); };
  $("legend").append(b);
});
$("legend").insertAdjacentHTML("beforeend", `<span class="note" id="legend-note"></span>`);
new ResizeObserver(() => document.body.style.setProperty("--bar-h", $("bar").offsetHeight + "px")).observe($("bar"));

(async () => {
  try { state.positions = JSON.parse(localStorage.getItem("dvr:positions") || "{}"); } catch { state.positions = {}; }
  const [vods, embeds] = await Promise.all([
    fetch("data/vods.json").then((r) => r.json()),
    fetch("data/embeds.json").then((r) => (r.ok ? r.json() : [])).catch(() => []),
  ]);
  state.vods = vods.sort((a, b) => b.start - a.start);
  state.embeds = embeds;
  const q = new URLSearchParams(location.search).get("q");
  if (q) { $("search").value = q; state.query = q.toLowerCase(); }
  render();
})();
pasteBox($("paste-form"), $("paste"));
