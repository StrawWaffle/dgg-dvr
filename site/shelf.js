"use strict";
// The shelf: every stream as a video tape, newest first, one shelf per month.

const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const shelf = document.getElementById("shelf");
let vods = [], positions = {};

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
// Titles read "2026-12-01 destiny chillin' breh": the date is on the label already.
const cleanTitle = (t) => t.replace(/^\d{4}[- ]\d\d[- ]\d\d\s+(destiny\s+)?/i, "") || t;
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const watchUrl = (id, t) => `watch.html?v=${encodeURIComponent(id)}${t ? "&t=" + linkTime(t) : ""}`;

// A reel's tape: from the bare hub (34%) to a full reel (100%).
const reel = (share) => {
  const r = el("span", "reel");
  r.style.setProperty("--tape", (34 + 66 * Math.min(1, Math.max(0, share))).toFixed(1) + "%");
  r.append(el("span", "hub"));
  return r;
};

function tape(v, hits) {
  const watched = positions[v.id] && positions[v.id].t > 30 ? Math.min(positions[v.id].t, v.duration) : 0;
  const a = el("a", "tape");
  a.href = watchUrl(v.id, watched);
  const d = new Date(v.date + "T12:00:00Z");
  a.title = `${v.title}\n${fmt(v.duration)}${v.chapters.length ? ` · ${v.chapters.length} chapters` : ""}`;

  const label = el("span", "label");
  const top = el("span", "label-top");
  top.append(el("span", "", `${v.date} · ${DAYS[d.getUTCDay()]}`), el("span", "", fmt(v.duration)));
  label.append(top, el("span", "label-title", cleanTitle(v.title)));

  const win = el("span", "window");
  const thumb = el("img", "thumb");
  thumb.src = `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`;
  thumb.alt = ""; thumb.loading = "lazy";
  // Left reel holds what's left to watch, the right one what's been watched.
  win.append(thumb, reel(1 - watched / v.duration), reel(watched / v.duration));

  const foot = el("span", "tape-foot");
  foot.append(el("span", "", watched ? `RESUME ${fmt(watched)}` : v.chapters.length ? `${v.chapters.length} CH` : ""),
    el("span", "", v.source === "kick" ? "KICK" : "CHAT"));

  a.append(label, win, foot);
  const box = el("div", "tape-box");
  box.append(a);
  if (hits && hits.length) {
    const ul = el("ul", "hits");
    for (const [t, text] of hits.slice(0, 4)) {
      const li = el("li"), link = el("a", "", "");
      link.href = watchUrl(v.id, t);
      link.append(el("time", "", fmt(t)), " " + text);
      li.append(link); ul.append(li);
    }
    box.append(ul);
  }
  return box;
}

function render() {
  const q = document.getElementById("search").value.trim().toLowerCase();
  shelf.textContent = "";
  let shown = 0, month = null, row = null;
  for (const v of vods) {
    let hits = null;
    if (q) {
      const inTitle = v.title.toLowerCase().includes(q);
      hits = v.chapters.filter(([, text]) => text.toLowerCase().includes(q));
      if (!inTitle && !hits.length) continue;
    }
    const m = v.date.slice(0, 7);
    if (m !== month) {
      month = m;
      const h = el("h2", "shelf-head", `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`);
      row = el("div", "shelf-row");
      shelf.append(h, row);
    }
    row.append(tape(v, hits));
    shown++;
  }
  if (!shown) shelf.append(el("p", "empty", q ? "No tape matches that." : "No tapes yet."));
  document.getElementById("count").textContent = `${shown} TAPE${shown === 1 ? "" : "S"}`;
}

(async () => {
  try { positions = JSON.parse(localStorage.getItem("dvr:positions") || "{}"); } catch { positions = {}; }
  vods = await fetch("data/vods.json").then((r) => r.json());
  vods.sort((a, b) => b.start - a.start);
  const search = document.getElementById("search");
  const q = new URLSearchParams(location.search).get("q");
  if (q) search.value = q;
  let timer;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const u = new URL(location.href);
      if (search.value.trim()) u.searchParams.set("q", search.value.trim()); else u.searchParams.delete("q");
      history.replaceState(null, "", u);
      render();
    }, 150);
  });
  render();
})();
