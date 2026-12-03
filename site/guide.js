"use strict";
// The guide: every stream's Last Week on Destiny breakdown laid out on one page.
// Boring mode (the default): every stream as a thumbnail, newest first.
// Clock view: one row per day in the viewer's time zone, 00:00 to 24:00, with what chat
// watched in between (mitchdev.net). Stream view: one row per stream, from its start.

const DAY = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTH = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const $ = (id) => document.getElementById(id);
const guide = $("guide"), tip = $("gtip");

const prefs = (() => { try { return JSON.parse(localStorage.getItem("dvr:guide") || "{}"); } catch { return {}; } })();
const state = {
  vods: [], embeds: [], kick: [], positions: {},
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

// A stream as segments [start, end) in seconds of video, each with its kind and text.
// Worked out once per stream: with every year listed that is 30,000+ segments.
function segments(v) {
  if (v._segs) return v._segs;
  if (!v.chapters.length) return (v._segs = [{ a: 0, e: v.duration, kind: -1, text: cleanTitle(v.title) }]);
  return (v._segs = v.chapters.map(([t, label], i) => ({
    a: t, e: i + 1 < v.chapters.length ? v.chapters[i + 1][0] : v.duration,
    kind: kindOf(label), text: label, low: label.toLowerCase(),
  })).filter((s) => s.e > s.a));
}

function matches(s, v) {
  if (state.kind !== null && s.kind !== state.kind) return false;
  if (state.query && !(s.low ?? s.text.toLowerCase()).includes(state.query) && !(v._low ??= v.title.toLowerCase()).includes(state.query)) return false;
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
  const streams = state.vods.map((v) => [v.start, v.start + v.duration, v]); // newest start first
  const longest = Math.max(...state.vods.map((v) => v.duration));
  let from = 0; // first stream that started before this day ends (days go newest first too)
  const embeds = [...state.embeds].sort((a, b) => b[0] - a[0]);
  const longestEmbed = Math.max(0, ...embeds.map(([a, e]) => e - a));
  let embedFrom = 0;
  let d1 = null; // the next day's midnight, from the step before
  for (let day = Date.UTC(top.y, top.m - 1, top.d); day >= firstDay; day -= 86400000) {
    const cal = new Date(day), y = cal.getUTCFullYear(), m = cal.getUTCMonth() + 1, dd = cal.getUTCDate();
    // Usually exactly a day before the next midnight; ask the slow way only across a DST change.
    let d0 = d1 === null ? null : d1 - 86400;
    if (d0 === null || (({ h, mi }) => h || mi)(zoneParts(d0, state.tz))) d0 = zoneTime(y, m, dd, 0, 0, 0, state.tz);
    if (d1 === null) { const next = new Date(day + 86400000); d1 = zoneTime(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, 0, state.tz); }
    const blocks = [], vods = [], marks = [], cover = [];
    while (from < streams.length && streams[from][0] >= d1) from++;
    for (let j = from; j < streams.length && streams[j][0] > d0 - longest; j++) {
      const [s0, s1, v] = streams[j];
      if (s1 <= d0) continue;
      vods.push(v); cover.push([s0, s1]);
      for (const s of segments(v)) {
        const a = Math.max(s0 + s.a, d0), e = Math.min(s0 + s.e, d1);
        if (e > a) blocks.push({ ...s, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, v, at: a - s0, abs: a });
      }
      const p = state.positions[v.id];
      if (p && s0 + p.t >= d0 && s0 + p.t < d1) marks.push((s0 + p.t - d0) / (d1 - d0) * span);
    }
    if (state.showEmbeds) {
      while (embedFrom < embeds.length && embeds[embedFrom][0] >= d1) embedFrom++;
      for (let j = embedFrom; j < embeds.length && embeds[j][0] > d0 - longestEmbed; j++) {
        const [a0, e0, platform, name] = embeds[j];
        if (e0 <= d0) continue;
        // Only the parts no stream covers.
        let pieces = [[Math.max(a0, d0), Math.min(e0, d1)]];
        for (const [c0, c1] of cover) pieces = pieces.flatMap(([a, e]) => [[a, Math.min(e, c0)], [Math.max(a, c1), e]]).filter(([a, e]) => e - a >= 300);
        for (const [a, e] of pieces) blocks.push({ emb: true, platform, text: name, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, abs: a, end: e,
          rec: platform === "kick" ? kickRecording(name, a, e) : null });
      }
    }
    const dow = cal.getUTCDay();
    rows.push({
      month: y * 12 + m - 1, y, m, label: dayLabel({ dow, m, d: dd }),
      weekend: dow === 0 || dow === 6, span, vods, blocks, marks,
      now: Date.now() / 1000 >= d0 && Date.now() / 1000 < d1 ? (Date.now() / 1000 - d0) / (d1 - d0) * span : null,
    });  d1 = d0;
  }
  return { rows, span, ticks: Array.from({ length: 9 }, (_, i) => [i * 10800, `${pad(i * 3 % 24)}:00`]) };
}

// The Kick recording of an embedded channel that was live during [a, e), while Kick still has it
// (data/kick-vods.json: [channel, start, end, expires, playlist, title], from the updater).
function kickRecording(name, a, e) {
  const ch = name.toLowerCase(), now = Date.now() / 1000;
  let best = null, most = 0;
  for (const r of state.kick) {
    if (r[0] !== ch || r[3] <= now) continue;
    const overlap = Math.min(e, r[2]) - Math.max(a, r[1]);
    if (overlap > most) { most = overlap; best = r; }
  }
  return best && { channel: best[0], start: best[1], end: best[2], expires: best[3], src: best[4], title: best[5] };
}
// Plays the recording at the moment `at` (unix), with destiny.gg chat from then.
function kickUrl(rec, name, at) {
  const u = new URLSearchParams({ kick: rec.src, start: rec.start, title: `${name}: ${rec.title}`.slice(0, 200) });
  const t = Math.max(0, Math.min(at, rec.end - 5) - rec.start);
  if (t > 1) u.set("t", linkTime(t));
  return "watch.html?" + u;
}

// ---------- drawing ----------
const PLATFORM = { kick: "K", youtube: "YT", twitch: "TTV", rumble: "R", angelthump: "AT", facebook: "FB", vimeo: "V" };
function renderGuide() {
  const { rows, span, ticks } = state.view === "clock" ? clockRows() : streamRows();
  state.rows = rows;
  $("ticks").innerHTML = ticks.map(([t, l]) => `<span style="left:${t / span * 100}%">${l}</span>`).join("");
  guide.style.setProperty("--tick", `calc(100% / ${ticks.length - 1})`);
  const filtering = state.query || state.kind !== null;
  let shown = 0;
  for (const r of rows) {
    r.any = r.blocks.some((b) => !b.emb && matches(b, b.v));
    if (r.any || (!filtering && r.vods.length)) shown += r.vods.length;
  }
  let month = null;
  startDrawing(rows.length, (i, out) => {
    const r = rows[i];
    if (r.month !== month) {
      month = r.month;
      out.append(monthHead(r.m, r.y));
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
    for (const b of r.blocks) {
      const el = document.createElement(b.emb && !b.rec ? "span" : "a");
      el.className = "blk" + (b.emb ? " emb" + (b.rec ? " play" : "") : b.kind < 0 ? " plain" : "");
      el.style.left = (b.x / span * 100) + "%";
      el.style.width = (b.w / span * 100) + "%";
      if (b.emb) {
        el.dataset.p = PLATFORM[b.platform] || b.platform;
        if (b.rec) el.href = kickUrl(b.rec, b.text, b.abs);
        if (filtering) el.classList.add("dim");
      } else {
        el.style.background = b.kind >= 0 ? KINDS[b.kind][1] : "";
        el.href = watchUrl(b.v.id, b.at);
        if (!matches(b, b.v)) el.classList.add("dim");
      }
      if (b.w / span > 0.045) el.append(b.text.replace(/^[^:]{1,30}:\s*/, ""));
      el._b = b;
      track.append(el);
    }
    for (const m of r.marks) { const k = document.createElement("span"); k.className = "mark"; k.style.left = (m / span * 100) + "%"; track.append(k); }
    if (r.now !== null && r.now !== undefined) { const k = document.createElement("span"); k.className = "nowline"; k.style.left = (r.now / span * 100) + "%"; track.append(k); }
    if (filtering && !r.any) row.classList.add("off");
    if (i === state.sel) row.classList.add("sel");
    row.append(who, track);
    out.append(row);
  }, rows.length ? null : "No streams yet.", (i) => rows[i].y, (i) => rows[i].any, (i) => {
    const b = rows[i].blocks.find((b) => !b.emb && (!filtering || matches(b, b.v)));
    return b ? watchUrl(b.v.id, filtering ? b.at : 0) : null;
  });
  return shown;
}

// Boring mode: a grid of thumbnails by month. Search and the legend narrow it to the
// streams with a matching segment, and each tile then opens at that segment.
function renderList() {
  const filtering = state.query || state.kind !== null;
  const items = [];
  for (const v of state.vods) {
    const hit = filtering ? segments(v).find((s) => matches(s, v)) : null;
    if (!filtering || hit) items.push({ v, hit });
  }
  state.rows = items.map(({ v }) => ({ vods: [v] }));
  let month = null, grid = null;
  startDrawing(items.length, (i, out) => {
    const { v, hit } = items[i];
    const p = zoneParts(v.start, state.tz);
    if (p.y * 12 + p.m !== month || !grid) {
      month = p.y * 12 + p.m;
      grid = document.createElement("div"); grid.className = "tiles";
      out.append(monthHead(p.m, p.y), grid);
    }
    grid.append(tile(v, hit, i));
  }, items.length ? null : filtering ? "No streams match." : "No streams yet.", (i) => zoneParts(items[i].v.start, state.tz).y, () => true,
  (i) => watchUrl(items[i].v.id, items[i].hit ? items[i].hit.a : 0));
  if (!filtering) continueRow();
  return items.length;
}

// "~": the start is only the rough one from chat's !live replies, so chat may need syncing.
const ROUGH = "Rough start time: chat may need syncing (FIND in the player)";
function tile(v, hit, i) {
    const segs = segments(v), p = zoneParts(v.start, state.tz);
    const pos = state.positions[v.id];
    const a = document.createElement("a");
    a.className = "tile" + (i !== undefined && i === state.sel ? " sel" : "");
    if (i !== undefined) a.dataset.i = i;
    a.href = watchUrl(v.id, hit ? hit.a : pos ? pos.t : 0);
    const strip = segs.map((s) => `<i style="width:${(s.e - s.a) / v.duration * 100}%;background:${s.kind >= 0 ? KINDS[s.kind][1] : "#2a3330"}"></i>`).join("");
    const prog = pos ? `<span class="prog" style="width:${Math.min(100, pos.t / v.duration * 100)}%"></span>` : "";
    a.innerHTML = `<div class="th"><img loading="lazy" alt="" src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/mqdefault.jpg">`
      + `<span class="len">${hm(v.duration)}</span>${prog}<div class="strip">${strip}</div></div>`
      + `<div class="meta"><span class="d${p.dow === 0 || p.dow === 6 ? " wk" : ""}">${dayLabel(p)}</span> <span class="m">${clock(v.start)}</span>${v.source === "live" ? ` <span class="rough" title="${ROUGH}">~</span>` : ""}</div>`
      + `<div class="ti"></div>`;
    a.querySelector(".ti").textContent = cleanTitle(v.title);
    if (hit) {
      const h = document.createElement("div");
      h.className = "hit"; h.textContent = `${hms(hit.a)} ${hit.text.replace(/^[^:]{1,30}:\s*/, "")}`;
      a.append(h);
    }
    return a;
}

// Continue watching: streams started in this browser (the positions the player saves) and not
// near their end, most recently watched first, one row of them above the months.
// × hides one until it's watched again; the place in it and its progress bar stay.
const dismissed = (() => { try { return JSON.parse(localStorage.getItem("dvr:dismissed") || "{}"); } catch { return {}; } })();
function continueRow() {
  const vods = new Map(state.vods.map((v) => [v.id, v]));
  const started = Object.entries(state.positions)
    .filter(([id, p]) => vods.has(id) && p.t > 60 && p.t < vods.get(id).duration - 300 && !((dismissed[id] || 0) >= (p.at || 0)))
    .sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 12);
  if (!started.length) return;
  const h = document.createElement("div");
  h.className = "month"; h.textContent = "CONTINUE WATCHING";
  const row = document.createElement("div");
  row.className = "tiles continue";
  for (const [id] of started) {
    const v = vods.get(id), wrap = document.createElement("div");
    wrap.className = "cw";
    const x = document.createElement("button");
    x.type = "button"; x.className = "dismiss"; x.textContent = "×";
    x.title = "Remove from continue watching"; x.setAttribute("aria-label", `Remove ${cleanTitle(v.title)} from continue watching`);
    x.onclick = () => {
      dismissed[id] = Date.now();
      try { localStorage.setItem("dvr:dismissed", JSON.stringify(dismissed)); } catch { /* fine */ }
      wrap.remove();
      if (!row.children.length) { h.remove(); row.remove(); }
    };
    wrap.append(tile(v, null), x);
    row.append(wrap);
  }
  guide.prepend(h, row);
}

// ---------- drawing a little at a time ----------
// Every year at once is tens of thousands of elements, so only what is near the screen is
// drawn: the newest months first, more as the page scrolls towards the end.
const AHEAD = 2500; // px below the window to have ready
const draw = { n: 0, done: 0, item: null, end: document.createElement("div") };
draw.end.className = "draw-end";
function monthHead(m, y) {
  const h = document.createElement("div");
  h.className = "month"; h.dataset.ym = `${y}-${pad(m)}`; h.textContent = `${MONTH[m - 1]} ${y}`;
  return h;
}
function startDrawing(n, item, empty, yearOf, hitOf, urlOf) {
  Object.assign(draw, { n, done: 0, item });
  // Year links: where each year's first item is (rows run newest first), and while searching or
  // filtering, how many streams that year match, jumping to the first match.
  const filtering = state.query || state.kind !== null;
  const first = new Map(), hits = new Map(), firstHit = new Map();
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
      b.type = "button"; b.textContent = y; b.title = `Scroll to ${y}`;
      b.dataset.y = y;
      if (filtering) {
        const c = document.createElement("span"); c.className = "n"; c.textContent = hits.get(y) || 0; b.append(c);
        b.disabled = !hits.get(y);
        b.title = `${hits.get(y) || 0} matching in ${y}`;
      }
      b.onclick = () => {
        fill(i + 60); // and a screenful past it, so the year can scroll to the top
        guide.querySelector(`[data-i="${i}"]`)?.closest(".tiles, #guide > .row")?.previousElementSibling?.scrollIntoView();
        markYear();
      };
      years.append(b);
    }
  }
  // A random stream: from the matches while searching, otherwise from all of them.
  const pick = document.createElement("button");
  pick.type = "button"; pick.className = "random"; pick.textContent = "RANDOM";
  pick.title = filtering ? "Play a random matching stream, from its match" : "Play a random stream";
  pick.disabled = !draw.n || (filtering && !hits.size);
  pick.onclick = () => {
    const pool = [];
    for (let i = 0; i < n; i++) if (!filtering || hitOf(i)) pool.push(i);
    for (let tries = 0; tries < 50 && pool.length; tries++) {
      const url = urlOf(pool[Math.floor(Math.random() * pool.length)]);
      if (url) { location.href = url; return; }
    }
  };
  years.append(pick);
  guide.textContent = "";
  if (empty) { const p = document.createElement("p"); p.className = "empty"; p.textContent = empty; guide.append(p); }
  guide.append(draw.end);
  fill();
  markYear();
}
// Draws items up to index `upto` (or until the end marker is AHEAD px below the window).
function fill(upto = -1) {
  const t0 = performance.now();
  while (draw.done < draw.n && (draw.done <= upto || draw.end.getBoundingClientRect().top < innerHeight + AHEAD * pageZoom())) {
    const frag = document.createDocumentFragment();
    const stop = Math.min(draw.n, draw.done + 24);
    for (; draw.done < stop; draw.done++) draw.item(draw.done, frag);
    draw.end.before(frag);
    if (upto < 0 && performance.now() - t0 > 40) { requestAnimationFrame(() => fill()); break; } // keep scrolling smooth
  }
}
// The year being looked at, lit in the year links.
function markYear() {
  const top = Math.max(0, $("legend").getBoundingClientRect().bottom) + 60 * pageZoom();
  let ym = null;
  for (const h of guide.querySelectorAll(".month[data-ym]")) { if (h.getBoundingClientRect().top > top) break; ym = h.dataset.ym; }
  ym ??= guide.querySelector(".month[data-ym]")?.dataset.ym;
  for (const b of $("years").querySelectorAll("button[data-y]")) b.setAttribute("aria-current", !!ym && ym.startsWith(b.dataset.y + "-"));
}
let fillQueued = false;
addEventListener("scroll", () => { if (!fillQueued) { fillQueued = true; requestAnimationFrame(() => { fillQueued = false; fill(); markYear(); }); } }, { passive: true });
addEventListener("resize", () => fill());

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
    if (b.rec) {
      const x = zoneParts(b.rec.expires, state.tz);
      line("", `Click to watch ${b.text}'s Kick VOD with destiny.gg chat`);
      line("m", `Kick keeps it until ${x.y}-${pad(x.m)}-${pad(x.d)}`);
    }
  } else {
    const kind = b.kind >= 0 ? KINDS[b.kind][0] : "Stream";
    line("k", `${kind} · ${hms(b.a)}–${hms(b.e)}`);
    line("", b.text.replace(/^[^:]{1,30}:\s*/, ""));
    const p = zoneParts(b.v.start, state.tz);
    line("m", `${DAY[p.dow]} ${p.y}-${pad(p.m)}-${pad(p.d)} · started ${b.v.source === "live" ? "~" : ""}${clock(b.v.start)} · ${cleanTitle(b.v.title)}`);
    if (b.v.source === "live") line("m", ROUGH);
  }
  return f;
}
guide.addEventListener("mousemove", (e) => {
  const el = e.target.closest(".blk");
  if (!el) { tip.hidden = true; return; }
  tip.textContent = ""; tip.append(tipText(el._b)); tip.hidden = false;
  // Measure at the top-left, where it has its full width, then keep it inside the window.
  tip.style.left = "0px"; tip.style.top = "0px";
  const z = pageZoom(), cx = e.clientX / z, cy = e.clientY / z; // in page pixels, like the tip
  const w = tip.offsetWidth, h = tip.offsetHeight, vw = document.documentElement.clientWidth / z, vh = document.documentElement.clientHeight / z;
  const x = cx + 12 + w + 8 > vw ? cx - w - 12 : cx + 12;
  const y = cy + 16 + h + 8 > vh ? cy - h - 10 : cy + 16;
  tip.style.left = Math.max(8, Math.min(x, vw - w - 8)) + "px";
  tip.style.top = Math.max(8, Math.min(y, vh - h - 8)) + "px";
});
guide.addEventListener("mouseleave", () => (tip.hidden = true));
guide.addEventListener("click", (e) => {
  const el = e.target.closest("a.blk");
  if (!el || el._b.kind >= 0) return;
  // An embed, or a stream with no breakdown: start where it was clicked.
  e.preventDefault();
  const r = el.getBoundingClientRect(), b = el._b, f = (e.clientX - r.left) / r.width;
  location.href = b.emb ? kickUrl(b.rec, b.text, b.abs + f * (b.end - b.abs)) : watchUrl(b.v.id, b.at + f * b.w);
});

function select(i) {
  const rows = state.rows;
  if (!rows.length) return;
  state.sel = Math.max(0, Math.min(rows.length - 1, i));
  fill(state.sel);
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
$("legend").insertAdjacentHTML("beforeend", `<span class="note" id="legend-note"></span><span id="years"></span>`);
const stuck = new ResizeObserver(() => {
  document.body.style.setProperty("--bar-h", $("bar").offsetHeight + "px");
  document.body.style.setProperty("--legend-h", $("legend").offsetHeight + "px");
});
stuck.observe($("bar")); stuck.observe($("legend"));

(async () => {
  try { state.positions = JSON.parse(localStorage.getItem("dvr:positions") || "{}"); } catch { state.positions = {}; }
  const [vods, embeds, kick] = await Promise.all([
    fetch("data/vods.json").then((r) => r.json()),
    fetch("data/embeds.json").then((r) => (r.ok ? r.json() : [])).catch(() => []),
    fetch("data/kick-vods.json").then((r) => (r.ok ? r.json() : [])).catch(() => []),
  ]);
  state.vods = vods.sort((a, b) => b.start - a.start);
  state.embeds = embeds;
  state.kick = kick;
  const q = new URLSearchParams(location.search).get("q");
  if (q) { $("search").value = q; state.query = q.toLowerCase(); }
  render();
})();
pasteBox($("paste-form"), $("paste"));
