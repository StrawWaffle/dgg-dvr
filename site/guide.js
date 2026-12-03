"use strict";
// The guide: every stream's Last Week on Destiny breakdown laid out on one page.
// Boring mode (the default): every stream as a thumbnail, newest first.
// Clock view: one row per day in the viewer's time zone, 00:00 to 24:00, with what chat
// watched in between (mitchdev.net). Stream view: one row per stream, from its start.

const DAY = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTH = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const $ = (id) => document.getElementById(id);
const guide = $("guide"), tip = $("gtip");

// The address carries the view (?view=clock), the embed rank (&embeds=2, or off) and the search
// (&q=), so a link opens the same page; ?at=<unix> (from the player) picks that moment's day.
const params = new URLSearchParams(location.search);
const VIEWS = ["list", "clock", "stream"];
const CHANNELS = ["anythingelse"]; // as in scripts/kick_vods.py
const prefs = (() => { try { return JSON.parse(localStorage.getItem("dvr:guide") || "{}"); } catch { return {}; } })();
const rankParam = { off: -1, 1: 0, 2: 1, 3: 2 }[params.get("embeds")];
const state = {
  vods: [], embeds: [], kick: [], positions: {},
  view: VIEWS.includes(params.get("view")) ? params.get("view") : VIEWS.includes(prefs.view) ? prefs.view : "list",
  // Boring mode lists Destiny's streams, or one of CHANNELS' Kick recordings (while Kick keeps them).
  channel: CHANNELS.includes(params.get("channel")) ? params.get("channel") : "",
  // Which embed the 24 h view shows between streams: -1 none, 0 the most watched, 1 the 2nd, 2 the 3rd.
  embedRank: rankParam ?? ([-1, 0, 1, 2].includes(prefs.embedRank) ? prefs.embedRank : prefs.embeds === false ? -1 : 0),
  tz: prefs.tz || "", // "" = the browser's own zone
  collapsed: prefs.collapsed || {}, // shelves above the months that the viewer folded away
  embedSort: prefs.embedSort === "new" ? "new" : "watched", // top embeds: longest watched, or newest first
  kind: null, query: "", rows: [], sel: -1, cur: -1, // cur: the picked block in the selected row (←→)
};
const savePrefs = () => { try { localStorage.setItem("dvr:guide", JSON.stringify({ view: state.view, embedRank: state.embedRank, tz: state.tz, collapsed: state.collapsed, embedSort: state.embedSort })); } catch { /* fine */ } };
function syncUrl() {
  const u = new URL(location.href);
  u.searchParams.set("view", state.view);
  if (state.view === "clock" && state.embedRank !== 0) u.searchParams.set("embeds", state.embedRank < 0 ? "off" : state.embedRank + 1);
  else u.searchParams.delete("embeds");
  if (state.view === "list" && state.channel) u.searchParams.set("channel", state.channel); else u.searchParams.delete("channel");
  u.searchParams.delete("at");
  history.replaceState(null, "", u);
}

const pad = (n) => String(n).padStart(2, "0");
const hms = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const hm = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}`; };
const clock = (u) => { const p = zoneParts(u, state.tz); return `${pad(p.h)}:${pad(p.mi)}`; };
const dayLabel = (p) => `${DAY[p.dow]} ${pad(p.m)}/${pad(p.d)}`;
const linkTime = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + "h" : "") + (h || m ? m + "m" : "") + (s % 60) + "s"; };
const watchUrl = (id, t) => `watch.html?v=${encodeURIComponent(id)}${t > 1 ? "&t=" + linkTime(t) : ""}`;
const shortDate = (u) => { const p = zoneParts(u, state.tz); return `${p.d} ${MONTH[p.m - 1].slice(0, 3)}`; };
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
  const embeds = state.embedRank < 0 ? [] : state.embeds.filter((r) => (r[4] || 0) === state.embedRank).sort((a, b) => b[0] - a[0]);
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
    if (embeds.length) {
      while (embedFrom < embeds.length && embeds[embedFrom][0] >= d1) embedFrom++;
      for (let j = embedFrom; j < embeds.length && embeds[j][0] > d0 - longestEmbed; j++) {
        const [a0, e0, platform, name] = embeds[j];
        if (e0 <= d0) continue;
        // Only the parts no stream covers.
        let pieces = [[Math.max(a0, d0), Math.min(e0, d1)]];
        for (const [c0, c1] of cover) pieces = pieces.flatMap(([a, e]) => [[a, Math.min(e, c0)], [Math.max(a, c1), e]]).filter(([a, e]) => e - a >= 300);
        for (const [a, e] of pieces) blocks.push({ emb: true, platform, text: name, x: (a - d0) / (d1 - d0) * span, w: (e - a) / (d1 - d0) * span, abs: a, end: e, rank: state.embedRank,
          rec: platform === "kick" ? kickRecording(name, a, e) : null });
      }
    }
    const dow = cal.getUTCDay();
    rows.push({
      month: y * 12 + m - 1, y, m, label: dayLabel({ dow, m, d: dd }), d0, d1,
      weekend: dow === 0 || dow === 6, span, vods, blocks, marks,
      now: Date.now() / 1000 >= d0 && Date.now() / 1000 < d1 ? (Date.now() / 1000 - d0) / (d1 - d0) * span : null,
    });  d1 = d0;
  }
  return { rows, span, ticks: Array.from({ length: 9 }, (_, i) => [i * 10800, `${pad(i * 3 % 24)}:00`]) };
}

// The Kick recording of an embedded channel that was live during [a, e), while Kick still has it
// (data/kick-vods.json: [channel, start, end, expires, playlist, title, thumbnail], from the updater).
function kickRecording(name, a, e) {
  const ch = name.toLowerCase(), now = Date.now() / 1000;
  let best = null, most = 0;
  for (const r of state.kick) {
    if (r[0] !== ch || r[3] <= now) continue;
    const overlap = Math.min(e, r[2]) - Math.max(a, r[1]);
    if (overlap > most) { most = overlap; best = r; }
  }
  return best && { channel: best[0], start: best[1], end: best[2], expires: best[3], src: best[4], title: best[5], thumb: best[6] };
}
// Plays the recording at the moment `at` (unix), with destiny.gg chat from then.
function kickUrl(rec, name, at) {
  const u = new URLSearchParams({ kick: rec.src, start: rec.start, title: `${name}: ${rec.title}`.slice(0, 200), exp: rec.expires });
  const t = Math.max(0, Math.min(at, rec.end - 5) - rec.start);
  if (t > 1) u.set("t", linkTime(t));
  return "watch.html?" + u;
}

// While searching, an embed matches on its channel or its Kick title (not while a kind is picked).
const embMatches = (b) => state.kind === null && !!state.query
  && (b.low ??= `${b.text} ${b.rec ? b.rec.title : ""}`.toLowerCase()).includes(state.query);

// ---------- drawing ----------
const PLATFORM = { kick: "K", youtube: "YT", twitch: "TTV", rumble: "R", angelthump: "AT", facebook: "FB", vimeo: "V" };
function renderGuide() {
  const { rows, span, ticks } = state.view === "clock" ? clockRows() : streamRows();
  state.rows = rows; state.cur = -1; state.embHits = 0;
  $("ticks").innerHTML = ticks.map(([t, l]) => `<span style="left:${t / span * 100}%">${l}</span>`).join("");
  guide.style.setProperty("--tick", `calc(100% / ${ticks.length - 1})`);
  const filtering = state.query || state.kind !== null;
  let shown = 0;
  for (const r of rows) {
    const streamHit = r.blocks.some((b) => !b.emb && matches(b, b.v)), embHits = r.blocks.filter((b) => b.emb && embMatches(b)).length;
    r.any = streamHit || embHits > 0;
    state.embHits += embHits;
    if (streamHit || (!filtering && r.vods.length)) shown += r.vods.length;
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
        if (filtering && !embMatches(b)) el.classList.add("dim");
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
    const b = rows[i].blocks.find((b) => (b.emb ? b.rec && filtering && embMatches(b) : !filtering || matches(b, b.v)));
    return !b ? null : b.emb ? kickUrl(b.rec, b.text, b.abs) : watchUrl(b.v.id, filtering ? b.at : 0);
  });
  return shown;
}

// Boring mode: a grid of thumbnails by month. Search and the legend narrow it to the
// streams with a matching segment, and each tile then opens at that segment.
function renderList() {
  if (state.channel) return renderChannel(state.channel);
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
  if (!filtering) { chatWatchedRow(); continueRow(); } // each goes on top: continue watching first
  tileWidth();
  return items.length;
}

// The shelves' tiles take the width of the month grid's (which stretches to fill its columns).
function tileWidth() {
  const t = guide.querySelector(".tiles:not(.continue) > .tile");
  if (t) guide.style.setProperty("--tile-w", t.getBoundingClientRect().width / pageZoom() + "px");
}
addEventListener("resize", () => { if (state.view === "list") tileWidth(); });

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

// A Kick recording (or another platform's embed) as a tile: Kick's thumbnail with the channel's
// name on it, or without one the name in its place.
function kickTile({ href, name, title, when, exp, prog, watched, thumb, label = "KICK", note = "" }) {
  const a = document.createElement("a"), p = zoneParts(when, state.tz);
  a.className = "tile"; a.href = href;
  if (note) a.title = note;
  a.innerHTML = `<div class="th kth${note ? " other" : ""}${thumb ? " pic" : ""}">${thumb ? `<img loading="lazy" alt="">` : ""}<span class="kname"></span><span class="len">${label}</span>${prog ? `<span class="prog" style="width:${Math.min(100, prog)}%"></span>` : ""}</div>`
    + `<div class="meta"><span class="d${p.dow === 0 || p.dow === 6 ? " wk" : ""}">${dayLabel(p)}</span> <span class="m">${clock(when)}${watched ? ` · chat watched ${hm(watched)}` : ""}${exp ? ` · Kick keeps it until ${shortDate(exp)}` : ""}</span></div>`
    + `<div class="ti"></div>`;
  a.querySelector(".kname").textContent = name;
  a.querySelector(".ti").textContent = title;
  if (thumb) { const img = a.querySelector("img"); img.src = thumb; img.onerror = () => { img.remove(); a.querySelector(".th").classList.remove("pic"); }; }
  return a;
}

// A row of tiles above the months that scrolls sideways (‹ › or a trackpad), with a heading that
// folds it away (remembered). Its tiles are as wide as the month grid's.
function shelf(key, title, tiles, extra) {
  const h = document.createElement("div"), b = document.createElement("button"), row = document.createElement("div");
  const nav = document.createElement("span");
  nav.className = "nav";
  for (const [d, label] of [[-1, "‹"], [1, "›"]]) {
    const n = document.createElement("button");
    n.type = "button"; n.textContent = label; n.dataset.d = d;
    n.setAttribute("aria-label", d < 0 ? "Scroll back" : "Scroll on");
    n.onclick = () => row.scrollBy({ left: d * row.clientWidth * 0.9, behavior: "smooth" });
    nav.append(n);
  }
  const ends = () => {
    const [back, on] = nav.children;
    back.disabled = row.scrollLeft <= 2;
    on.disabled = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
    nav.hidden = back.disabled && on.disabled;
  };
  row.addEventListener("scroll", ends, { passive: true });
  new ResizeObserver(ends).observe(row);
  h.className = "month shelf"; row.className = "tiles continue";
  b.type = "button"; b.setAttribute("aria-controls", (row.id = `shelf-${key}`));
  const show = () => {
    const folded = !!state.collapsed[key];
    b.textContent = `${folded ? "▸" : "▾"} ${title}${folded ? ` (${row.children.length})` : ""}`;
    b.setAttribute("aria-expanded", !folded); b.title = folded ? "Show" : "Hide";
    row.hidden = folded;
  };
  b.onclick = () => { state.collapsed[key] = !state.collapsed[key]; savePrefs(); show(); };
  row.append(...tiles); h.append(b, nav); show();
  if (extra) nav.before(extra);
  guide.prepend(h, row);
  return { h, row, show, ends };
}

// Continue watching: streams started in this browser (the positions the player saves) and not
// near their end, most recently watched first, one row of them above the months. Kick
// recordings opened in the player (dvr:kick-recent) count too, while Kick keeps them.
// × hides one until it's watched again; the place in it and its progress bar stay.
const dismissed = (() => { try { return JSON.parse(localStorage.getItem("dvr:dismissed") || "{}"); } catch { return {}; } })();
function continueRow() {
  const vods = new Map(state.vods.map((v) => [v.id, v]));
  const recent = (() => { try { return JSON.parse(localStorage.getItem("dvr:kick-recent") || "{}"); } catch { return {}; } })();
  const now = Date.now() / 1000;
  const items = [];
  for (const [id, p] of Object.entries(state.positions)) {
    if ((dismissed[id] || 0) >= (p.at || 0) || !(p.t > 60)) continue;
    const v = vods.get(id), r = recent[id];
    if (v && p.t < v.duration - 300) items.push({ id, at: p.at || 0, label: cleanTitle(v.title), el: () => tile(v, null) });
    else if (!v && r && r.src && (!r.exp || r.exp > now)) {
      const rec = state.kick.find((k) => k[4] === r.src), len = rec ? rec[2] - rec[1] : 0;
      if (len && p.t > len - 300) continue;
      const [name, ...rest] = (r.title || "Kick VOD").split(": ");
      const u = new URLSearchParams({ kick: r.src, title: r.title || "" });
      if (r.start) u.set("start", r.start);
      if (r.exp) u.set("exp", r.exp);
      u.set("t", linkTime(p.t));
      items.push({ id, at: p.at || 0, label: r.title || "Kick VOD", el: () => kickTile({ href: "watch.html?" + u, name: rest.length ? name : "Kick", title: rest.length ? rest.join(": ") : name,
        when: (r.start || 0) + p.t, exp: r.exp, prog: len ? p.t / len * 100 : 0, thumb: rec?.[6] }) });
    }
  }
  items.sort((a, b) => b.at - a.at).splice(30);
  if (!items.length) return;
  const tiles = items.map(({ id, label, el }) => {
    const wrap = document.createElement("div");
    wrap.className = "cw";
    const x = document.createElement("button");
    x.type = "button"; x.className = "dismiss"; x.textContent = "×";
    x.title = "Remove from continue watching"; x.setAttribute("aria-label", `Remove ${label} from continue watching`);
    x.onclick = () => {
      dismissed[id] = Date.now();
      try { localStorage.setItem("dvr:dismissed", JSON.stringify(dismissed)); } catch { /* fine */ }
      wrap.remove();
      if (!s.row.children.length) { s.h.remove(); s.row.remove(); }
      s.show();
    };
    wrap.append(el(), x);
    return wrap;
  });
  const clear = document.createElement("button");
  clear.type = "button"; clear.className = "clear"; clear.textContent = "CLEAR ALL";
  clear.title = "Remove everything from continue watching (places in them are kept)";
  clear.onclick = () => {
    for (const { id } of items) dismissed[id] = Date.now();
    try { localStorage.setItem("dvr:dismissed", JSON.stringify(dismissed)); } catch { /* fine */ }
    s.h.remove(); s.row.remove();
  };
  const s = shelf("continue", "CONTINUE WATCHING", tiles, clear);
}

// Top embeds of the last 30 days: what chat had up longest while Destiny was off, on any platform.
// A Kick embed counts per recording and plays it (where chat started watching); others count per
// sitting (the same embed with gaps under 2 h) and open the 24 h view at that moment.
const PLATFORM_NAME = { kick: "KICK", youtube: "YOUTUBE", twitch: "TWITCH", rumble: "RUMBLE", angelthump: "ANGELTHUMP", facebook: "FACEBOOK", vimeo: "VIMEO" };
function chatWatchedRow() {
  const now = Date.now() / 1000, groups = new Map(), sitting = new Map();
  for (const e of [...state.embeds].sort((a, b) => a[0] - b[0])) {
    if (e[4] || e[1] < now - 30 * 86400) continue;
    const rec = e[2] === "kick" ? kickRecording(e[3], e[0], e[1]) : null;
    let key = rec && rec.src;
    if (!key) {
      const who = `${e[2]}|${e[3].toLowerCase()}`, s = sitting.get(who);
      key = s && e[0] - s.last <= 7200 ? s.key : `${who}|${e[0]}`;
      sitting.set(who, { key, last: e[1] });
    }
    const g = groups.get(key) || { rec, platform: e[2], name: e[3], first: Infinity, watched: 0 };
    const a = rec ? Math.max(e[0], rec.start) : e[0], b = rec ? Math.min(e[1], rec.end) : e[1];
    g.watched += b - a; g.first = Math.min(g.first, a);
    groups.set(key, g);
  }
  const all = [...groups.values()].filter((g) => g.watched >= 1800);
  const tiles = () => all.sort(state.embedSort === "new" ? (a, b) => b.first - a.first : (a, b) => b.watched - a.watched).slice(0, 30)
    .map(({ rec, platform, name, first, watched }) => rec
      ? kickTile({ href: kickUrl(rec, name, first), name, title: rec.title, when: first, exp: rec.expires, watched, thumb: rec.thumb })
      : kickTile({ href: `./?view=clock&at=${first}`, name, title: "", when: first, watched,
        label: PLATFORM_NAME[platform] || platform.toUpperCase(), note: "Can't be played here: opens the 24 h view at that moment" }));
  if (!all.length) return;
  // Order: longest watched, or newest first (remembered).
  const sorts = document.createElement("span");
  sorts.className = "sorts";
  for (const [k, label, title] of [["watched", "MOST WATCHED", "Longest watched first"], ["new", "NEWEST", "Newest first"]]) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label; b.title = title; b.dataset.sort = k;
    b.setAttribute("aria-pressed", state.embedSort === k);
    b.onclick = () => {
      if (state.embedSort === k) return;
      state.embedSort = k; savePrefs();
      sorts.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", x.dataset.sort === k));
      s.row.replaceChildren(...tiles()); s.row.scrollLeft = 0; s.ends();
    };
    sorts.append(b);
  }
  const s = shelf("watched", "TOP EMBEDS · LAST 30 DAYS", tiles(), sorts);
}

// Boring mode for one of CHANNELS: its Kick recordings, newest first, each with destiny.gg chat.
const kickIdOf = (src) => "kick-" + ((/\/([\w-]+)\/media\//.exec(src) || [, "video"])[1]);
function renderChannel(ch) {
  const now = Date.now() / 1000;
  const recs = state.kick.filter((r) => r[0] === ch && r[3] > now && (!state.query || r[5].toLowerCase().includes(state.query)))
    .sort((a, b) => b[1] - a[1])
    .map(([, start, end, expires, src, title, thumb]) => ({ start, end, expires, src, title, thumb }));
  state.rows = recs.map((rec) => ({ vods: [], url: kickUrl(rec, ch, rec.start) }));
  let month = null, grid = null;
  startDrawing(recs.length, (i, out) => {
    const rec = recs[i], p = zoneParts(rec.start, state.tz), pos = state.positions[kickIdOf(rec.src)];
    if (p.y * 12 + p.m !== month || !grid) {
      month = p.y * 12 + p.m;
      grid = document.createElement("div"); grid.className = "tiles";
      out.append(monthHead(p.m, p.y), grid);
    }
    const t = kickTile({ href: pos ? kickUrl(rec, ch, rec.start + pos.t) : state.rows[i].url, name: hm(rec.end - rec.start), title: rec.title,
      when: rec.start, exp: rec.expires, prog: pos ? pos.t / (rec.end - rec.start) * 100 : 0, thumb: rec.thumb });
    t.dataset.i = i;
    if (i === state.sel) t.classList.add("sel");
    grid.append(t);
  }, recs.length ? null : state.query ? "No recordings match." : "No recordings that Kick still keeps.",
  (i) => zoneParts(recs[i].start, state.tz).y, () => true, (i) => state.rows[i].url);
  return recs.length;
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
  state.embHits = 0; state.cur = -1; tip.hidden = true; armed = null; // a tooltip from before would stay stuck
  document.body.dataset.channel = state.view === "list" ? state.channel : "";
  const shown = state.view === "list" ? renderList() : renderGuide();
  syncUrl();
  const hours = Math.round(state.vods.reduce((n, v) => n + v.duration, 0) / 3600);
  for (const b of $("channels").querySelectorAll("button")) b.setAttribute("aria-pressed", b.dataset.ch === state.channel);
  if (state.view === "list" && state.channel) $("count").textContent = `${shown} ${state.channel.toUpperCase()} RECORDINGS${state.query ? " MATCH" : ""}`;
  else $("count").textContent = state.query || state.kind !== null
    ? `${shown} OF ${state.vods.length} STREAMS${state.view === "clock" && state.embHits ? ` · ${state.embHits} EMBEDS` : ""} MATCH`
    : `${state.vods.length} STREAMS · ${hours.toLocaleString("en")} H`;
  $("view-list").setAttribute("aria-pressed", state.view === "list");
  $("view-clock").setAttribute("aria-pressed", state.view === "clock");
  $("view-stream").setAttribute("aria-pressed", state.view === "stream");
  $("embeds").value = state.embedRank;
  $("embeds").disabled = state.view !== "clock";
  $("legend-note").textContent = state.view === "list" ? "↑↓←→ ENTER" : `${touch.matches ? "TAP A SEGMENT TO SEE IT, AGAIN TO PLAY" : "CLICK A SEGMENT TO PLAY"} · ↑↓←→ ENTER`;
  [...$("legend").querySelectorAll("button")].forEach((b, i) => b.setAttribute("aria-pressed", state.kind === i));
  $("legend-play").hidden = state.view !== "clock" || state.embedRank < 0;
}

// ---------- interaction ----------
function tipText(b) {
  const f = document.createDocumentFragment();
  const line = (cls, text) => { const s = document.createElement("div"); if (cls) s.className = cls; s.textContent = text; f.append(s); };
  if (b.emb) {
    line("k", `${["Top", "2nd", "3rd"][b.rank || 0]} embed · ${b.platform} · ${b.text}`);
    line("m", `${clock(b.abs)}–${clock(b.end)} ${zoneShort()}, while Destiny was offline`);
    if (b.rec) {
      const x = zoneParts(b.rec.expires, state.tz);
      if (b.rec.title) line("", b.rec.title);
      line("m", `${touch.matches ? "Tap again" : "Click"} to watch ${b.text}'s Kick VOD with destiny.gg chat · Kick keeps it until ${x.y}-${pad(x.m)}-${pad(x.d)}`);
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
// The tooltip for a block, near (x, y) in the window, kept inside it.
function placeTip(el, clientX, clientY) {
  tip.textContent = ""; tip.append(tipText(el._b)); tip.hidden = false;
  // Measure at the top-left, where it has its full width, then keep it inside the window.
  tip.style.left = "0px"; tip.style.top = "0px";
  const z = pageZoom(), cx = clientX / z, cy = clientY / z; // in page pixels, like the tip
  const w = tip.offsetWidth, h = tip.offsetHeight, vw = document.documentElement.clientWidth / z, vh = document.documentElement.clientHeight / z;
  const x = cx + 12 + w + 8 > vw ? cx - w - 12 : cx + 12;
  const y = cy + 16 + h + 8 > vh ? cy - h - 10 : cy + 16;
  tip.style.left = Math.max(8, Math.min(x, vw - w - 8)) + "px";
  tip.style.top = Math.max(8, Math.min(y, vh - h - 8)) + "px";
}
const tipAt = (el) => { const r = el.getBoundingClientRect(); placeTip(el, r.left + Math.min(r.width / 2, 40), r.bottom); };
// Touch screens have no hover: the first tap on a segment shows what it is, the second plays it.
const touch = matchMedia("(hover: none)");
let armed = null;
guide.addEventListener("mousemove", (e) => {
  if (touch.matches) return;
  const el = e.target.closest(".blk");
  if (!el) { if (state.cur < 0) tip.hidden = true; return; }
  placeTip(el, e.clientX, e.clientY);
});
guide.addEventListener("mouseleave", () => { if (state.cur < 0) tip.hidden = true; });
addEventListener("scroll", () => { if (armed) { armed = null; tip.hidden = true; } }, { passive: true });
guide.addEventListener("click", (e) => {
  const any = e.target.closest(".blk");
  if (touch.matches && any && armed !== any) { e.preventDefault(); armed = any; tipAt(any); return; }
  if (!any && armed) { armed = null; tip.hidden = true; }
  const el = e.target.closest("a.blk");
  if (!el || el._b.kind >= 0) return;
  // An embed, or a stream with no breakdown: start where it was clicked.
  e.preventDefault();
  const r = el.getBoundingClientRect(), b = el._b, f = (e.clientX - r.left) / r.width;
  location.href = b.emb ? kickUrl(b.rec, b.text, b.abs + f * (b.end - b.abs)) : watchUrl(b.v.id, b.at + f * b.w);
});

function select(i, where = "nearest") {
  const rows = state.rows;
  if (!rows.length) return;
  state.sel = Math.max(0, Math.min(rows.length - 1, i));
  fill(state.sel);
  guide.querySelectorAll(".sel").forEach((r) => r.classList.remove("sel"));
  const row = guide.querySelector(`[data-i="${state.sel}"]`);
  if (row) { row.classList.add("sel"); row.scrollIntoView({ block: where }); }
  pick(-1);
}
// ←→ walk the segments and embeds of the selected row, left to right; ↑↓ keep to the same time.
const blocksOf = (i) => [...(guide.querySelector(`.row[data-i="${i}"]`)?.querySelectorAll(".blk") || [])].sort((a, b) => a._b.x - b._b.x);
function pick(j) {
  guide.querySelectorAll(".blk.cur").forEach((x) => x.classList.remove("cur"));
  const bl = blocksOf(state.sel);
  state.cur = j < 0 || !bl.length ? -1 : Math.min(bl.length - 1, j);
  if (state.cur < 0) { tip.hidden = true; return; }
  bl[state.cur].classList.add("cur"); tipAt(bl[state.cur]);
}
const nearest = (bl, x) => bl.reduce((best, el, j) => (Math.abs(el._b.x + el._b.w / 2 - x) < Math.abs(bl[best]._b.x + bl[best]._b.w / 2 - x) ? j : best), 0);
function moveRow(d) {
  const was = state.cur >= 0 ? blocksOf(state.sel)[state.cur]?._b : null;
  select(state.sel + d);
  const bl = blocksOf(state.sel);
  if (was && bl.length) pick(nearest(bl, was.x + was.w / 2));
}
// Boring mode: ↑↓ go to the tile above or below on screen (months break the grid, so by position).
function moveTile(d) {
  if (state.sel < 0) { if (d > 0 && shelves().length) shelfFocus(shelves()[0], 0); else select(0); return; }
  fill(state.sel + 40);
  const cur = guide.querySelector(`.tile[data-i="${state.sel}"]`);
  if (!cur) { select(state.sel + d); return; }
  const r = cur.getBoundingClientRect(), cx = r.left + r.width / 2;
  let best = null, top = null, dx = Infinity;
  for (const t of guide.querySelectorAll(".tile[data-i]")) {
    const q = t.getBoundingClientRect();
    if (d > 0 ? q.top <= r.top + 5 : q.top >= r.top - 5) continue; // not in a row past this one
    const closer = top === null || (d > 0 ? q.top < top - 5 : q.top > top + 5);
    if (!closer && Math.abs(q.top - top) > 5) continue; // a row further away
    const x = Math.abs(q.left + q.width / 2 - cx);
    if (closer || x < dx) { best = t; top = q.top; dx = x; }
  }
  if (best) select(+best.dataset.i);
  else if (d < 0 && shelves().length) shelfFocus(shelves().at(-1), cx); // up from the first row: the shelves
}
// The shelves above the months, by keyboard: ↑ from the first row of months reaches them, ←→ move
// along one, ↑↓ between them, ↓ from the last goes back to the months, Enter opens.
const shelves = () => [...guide.querySelectorAll(".tiles.continue:not([hidden])")].filter((r) => r.querySelector("a.tile"));
const midX = (el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
function shelfFocus(row, cx) {
  const tiles = [...row.querySelectorAll("a.tile")], box = row.getBoundingClientRect();
  let i = 0, best = Infinity;
  tiles.forEach((t, j) => {
    const r = t.getBoundingClientRect();
    if (r.right < box.left || r.left > box.right) return; // scrolled out of sight
    const dx = Math.abs(r.left + r.width / 2 - cx);
    if (dx < best) { best = dx; i = j; }
  });
  guide.querySelectorAll(".sel").forEach((r) => r.classList.remove("sel"));
  state.sel = -1;
  tiles[i].focus({ preventScroll: true });
  tiles[i].scrollIntoView({ block: "nearest", inline: "nearest" });
  // Keep the shelf's heading in sight too; the first shelf takes the page back to the top.
  if (row === shelves()[0]) scrollTo({ top: 0 });
  else row.previousElementSibling?.scrollIntoView({ block: "nearest" });
}
function shelfKey(e, row) {
  const tiles = [...row.querySelectorAll("a.tile")];
  const cur = e.target.closest(".cw")?.querySelector("a.tile") || e.target.closest("a.tile");
  const i = tiles.indexOf(cur), cx = midX(cur);
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const t = tiles[Math.max(0, Math.min(tiles.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))];
    t.focus({ preventScroll: true }); t.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  const list = shelves(), k = list.indexOf(row);
  if (e.key === "ArrowUp") { if (k > 0) shelfFocus(list[k - 1], cx); return; }
  if (k < list.length - 1) { shelfFocus(list[k + 1], cx); return; }
  // Down into the months: the tile of their first row nearest below.
  const first = [...guide.querySelectorAll(".tile[data-i]")].slice(0, 12);
  if (!first.length) return;
  cur.blur();
  const top0 = first[0].getBoundingClientRect().top;
  const row0 = first.filter((t) => Math.abs(t.getBoundingClientRect().top - top0) < 5);
  select(+row0.reduce((b, t) => (Math.abs(midX(t) - cx) < Math.abs(midX(b) - cx) ? t : b)).dataset.i);
}
function openBlock(el) {
  const b = el._b;
  if (b.emb) { if (b.rec) location.href = kickUrl(b.rec, b.text, b.abs); }
  else location.href = watchUrl(b.v.id, b.at);
}
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, select, textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
  const grid = state.view !== "list";
  const inShelf = e.target.closest(".tiles.continue");
  if (inShelf && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) { e.preventDefault(); shelfKey(e, inShelf); return; }
  if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); grid ? moveRow(1) : moveTile(1); }
  else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); grid ? moveRow(-1) : moveTile(-1); }
  else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    const d = e.key === "ArrowRight" ? 1 : -1;
    if (!grid) { select(state.sel + d); return; }
    if (state.sel < 0) select(0);
    const n = blocksOf(state.sel).length;
    if (n) pick(state.cur < 0 ? (d > 0 ? 0 : n - 1) : Math.max(0, state.cur + d));
  } else if (e.key === "Enter" && state.sel >= 0) {
    if (grid && state.cur >= 0) { const el = blocksOf(state.sel)[state.cur]; if (el) openBlock(el); return; }
    if (state.rows[state.sel].url) { location.href = state.rows[state.sel].url; return; }
    const v = state.rows[state.sel].vods[0];
    if (v) location.href = watchUrl(v.id, state.positions[v.id] ? state.positions[v.id].t : 0);
  } else if (e.key === "Escape" && state.cur >= 0) pick(-1);
  else if (e.key === "/") { e.preventDefault(); $("search").focus(); }
});

// Time zone: the browser's own by default, or one the viewer picks.
const zoneShort = () => new Intl.DateTimeFormat("en-US", { timeZone: zoneName(state.tz), timeZoneName: "short" }).formatToParts(new Date()).find((x) => x.type === "timeZoneName").value;
// The list holds the common zones; "Other zone…" opens a search over all of them.
(() => {
  const sel = $("tz"), find = $("tz-find"), { common, all } = zoneOptions();
  const opt = (value, text) => { const o = document.createElement("option"); o.value = value; o.textContent = text; return o; };
  sel.append(opt("", `Auto (${browserZone()})`), ...common.map(([z, n]) => opt(z, `${n} (${z})`)));
  const more = all.length ? opt("*", "Other zone… (search)") : null;
  if (more) { sel.append(more); $("tz-all").append(...all.map((z) => opt(z, z.replace(/_/g, " ")))); }
  const keep = () => { if (state.tz && ![...sel.options].some((o) => o.value === state.tz)) sel.insertBefore(opt(state.tz, state.tz.replace(/_/g, " ")), more); };
  keep();
  sel.value = state.tz;
  const close = () => { find.hidden = true; sel.hidden = false; };
  sel.onchange = () => {
    if (sel.value === "*") { sel.value = state.tz; sel.hidden = true; find.hidden = false; find.value = ""; find.focus(); return; }
    state.tz = sel.value; savePrefs(); render();
  };
  const choose = () => {
    const q = find.value.trim().toLowerCase().replace(/ /g, "_");
    if (!q) return;
    const z = all.find((x) => x.toLowerCase() === q) || all.find((x) => x.toLowerCase().split("/").pop().startsWith(q)) || all.find((x) => x.toLowerCase().includes(q));
    if (!z) return;
    state.tz = z; keep(); sel.value = z; close(); savePrefs(); render();
  };
  find.addEventListener("change", choose);
  find.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); choose(); } else if (e.key === "Escape") { close(); sel.focus(); } });
  find.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== find) close(); }, 150));
})();
for (const v of VIEWS) $(`view-${v}`).onclick = () => { state.view = v; state.sel = -1; savePrefs(); render(); };
for (const b of $("channels").querySelectorAll("button")) b.onclick = () => { state.channel = b.dataset.ch; state.sel = -1; render(); scrollTo(0, 0); };
$("embeds").onchange = () => { state.embedRank = Number($("embeds").value); savePrefs(); render(); };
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
$("legend").insertAdjacentHTML("beforeend", `<span class="play" id="legend-play" title="A Kick recording chat watched, which Kick still keeps: it plays here, with destiny.gg chat">▶ PLAYS HERE</span><span class="note" id="legend-note"></span><span id="years"></span>`);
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
  // From the player: the day it was at, with the segment or embed at that moment picked.
  const at = Number(params.get("at"));
  if (at > 0 && state.view === "clock") {
    const i = state.rows.findIndex((r) => at >= r.d0 && at < r.d1);
    if (i >= 0) {
      select(i, "center");
      const bl = blocksOf(i), x = at - state.rows[i].d0;
      if (bl.length) pick(bl.findIndex((el) => el._b.x <= x && x < el._b.x + el._b.w) >= 0 ? bl.findIndex((el) => el._b.x <= x && x < el._b.x + el._b.w) : nearest(bl, x));
    }
  }
})();
pasteBox($("paste-form"), $("paste"));
