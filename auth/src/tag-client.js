// The tagging page itself (tag.ts has its HTML). `base` and tag-lib.js come before it.
const NOW_URL = "https://dgg-dvr-stremio.strawwaffle.dev/now.json";
// The sheet's most used subjects (December 2026); anything else can be typed.
const SUBJECTS = ["Chatting", "Watching", "Clicking Links", "Talking w/", "Convo w/", "AFK", "IRL", "iPad", "Research", "DRAMA", "Events",
  "Reading", "Media", "Gaming", "TTS", "Debate", "Podcast", "Tech Support", "SLOP", "Other", "???"];
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

let streams = [], stream = null, worker = null;
let pieces = new Map(), cursor = 0, items = [], follow = true, loading = 0;
let live = null;                 // /now.json, when it's about the open stream
let clockPick = null;            // the clock picked by hand, else by whether he's live
let active = null, target = null; // the row being written; where the ticked rows were last pasted

// ---------- rows, kept in this browser: { stream id: [{ id, t, subject, topic, tick }] }, t on Kick's clock ----------
let store = {};
try { store = JSON.parse(localStorage.getItem("dvr:tags")) || {}; } catch {}
const tags = () => (stream && store[stream.id]) || [];
function save() {
  if (!tags().length) delete store[stream.id];
  try { localStorage.setItem("dvr:tags", JSON.stringify(store)); return true; }
  catch { $("copied").textContent = "This browser wouldn't save the rows: copy them before closing the page."; return false; }
}
addEventListener("storage", (e) => { // the page open in another tab
  if (e.key !== "dvr:tags") return;
  try { store = JSON.parse(e.newValue) || {}; } catch { store = {}; }
  drawTags(); drawLines();
});

// ---------- clocks: lines count from Kick's recording, the live YouTube video starts a little off it ----------
const liveShift = () => (live && live.youtube_start && stream.start ? stream.start - live.youtube_start : null);
const onLive = () => liveShift() !== null && (clockPick || (stream.live ? "live" : "kick")) === "live";
const shift = () => (onLive() ? liveShift() : 0);
const shown = (t) => clock(t + shift());

async function get(path) {
  const r = await fetch(base + path, { cache: "no-store" });
  if (r.status === 403) { location.href = base + "/"; throw new Error("signed out"); }
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

// ---------- the transcript ----------
function lineRow(p) {
  const b = el("button", { type: "button" }, el("time", { textContent: shown(p.t) }), el("span", { textContent: p.text }));
  b.onclick = () => pick(p);
  return b;
}
const chapRow = (c) => el("div", { className: "chap" }, el("time", { textContent: clock(c.sheet) }), "In the sheet: " + c.label);

function drawLines() {
  const box = $("lines"), s = shift();
  const list = phrases([...pieces.values()].sort((a, b) => a.piece - b.piece))
    .map((p) => ({ ...p, key: s + "|" + p.t.toFixed(1) + "|" + p.text }));
  // The sheet's rows are on the live video's clock.
  for (const [sheet, label] of (live && live.chapters) || []) {
    list.push({ t: sheet - (liveShift() || 0) - 0.05, sheet, label, key: "c|" + sheet + "|" + label });
  }
  list.sort((a, b) => a.t - b.t);
  const [head, tail] = sameEnds(items.map((i) => i.key), list.map((i) => i.key));
  // What's at the top of the view stays there, whatever is added above it.
  const kids = [...box.children], at = kids.findIndex((e) => e.offsetTop + e.offsetHeight > box.scrollTop);
  const keep = !follow && at >= 0 ? kids[at] : null, was = keep && keep.getBoundingClientRect().top;
  const had = new Map(kids.slice(head, kids.length - tail).map((e, i) => [items[head + i].key, e]));
  const fresh = list.slice(head, list.length - tail).map((i) => had.get(i.key) || (i.label === undefined ? lineRow(i) : chapRow(i)));
  const next = kids[kids.length - tail] || null, using = new Set(fresh);
  for (const e of had.values()) if (!using.has(e)) e.remove();
  // In place where they are already: moving a line would lose its focus.
  let here = head ? kids[head - 1].nextSibling : box.firstChild;
  for (const e of fresh) { if (e === here) here = here.nextSibling; else box.insertBefore(e, here || next); }
  items = list;
  mark();
  if (follow) toEnd();
  else if (keep && keep.isConnected) box.scrollTop += keep.getBoundingClientRect().top - was;
}
/** The line the active row's time is in. */
function mark() {
  const a = tags().find((r) => r.id === active);
  let on = -1;
  if (a) items.forEach((i, n) => { if (i.label === undefined && i.t <= a.t + 0.05) on = n; });
  [...$("lines").children].forEach((e, n) => e.classList.toggle("on", n === on));
  return on < 0 ? null : items[on];
}
function toEnd() { const b = $("lines"); b.scrollTop = b.scrollHeight; $("now").hidden = true; }
$("lines").addEventListener("scroll", () => {
  const b = $("lines"), end = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
  follow = end && !!stream && stream.live; $("now").hidden = end || !stream || !stream.live;
}, { passive: true });
$("now").onclick = () => { follow = true; toEnd(); };

// ---------- the rows ----------
/** A click on a line: a new row there, or the row just made there if nothing was written in it yet. */
function pick(p) {
  const list = store[stream.id] || (store[stream.id] = []);
  const blank = list.find((r) => r.id === active && !r.topic.trim());
  if (blank) blank.t = p.t;
  else { active = crypto.randomUUID(); list.push({ id: active, t: p.t, subject: "Chatting", topic: "", tick: true }); }
  follow = false; $("now").hidden = !stream.live;
  save(); drawTags(); mark();
  const topic = document.querySelector('[data-id="' + active + '"] .topic');
  if (topic) topic.focus({ preventScroll: matchMedia("(min-width: 901px)").matches });
}
function activate(id) {
  if (active === id) return;
  active = id;
  document.querySelectorAll(".fine").forEach((e) => e.remove());
  const r = tags().find((x) => x.id === id), box = document.querySelector('[data-id="' + id + '"]');
  if (r && box) box.append(fine(r));
  mark();
}
/** Under the active row: a second either way, or the word it starts at, and the video there. */
function fine(r) {
  const at = mark();
  const move = (t) => { r.t = Math.max(0, t); save(); drawTags(); mark(); };
  const box = el("div", { className: "fine" },
    el("button", { type: "button", textContent: "−1 s", onclick: () => move(r.t - 1) }),
    el("button", { type: "button", textContent: "+1 s", onclick: () => move(r.t + 1) }));
  if (at && at.rough) box.append(el("span", { className: "muted", textContent: "This stream's times are only right to about 12 seconds." }));
  else if (at) {
    const on = at.words.findIndex(([t]) => Math.abs(t - r.t) < 0.05); // words said together share a time
    at.words.forEach(([t, word], i) => {
      const b = el("button", { type: "button", textContent: word, title: shown(t), onclick: () => move(t) });
      b.setAttribute("aria-pressed", String(i === on));
      box.append(b);
    });
  }
  const url = watchAt(r.t);
  if (url) box.append(el("a", { href: url, target: "_blank", rel: "noopener", textContent: "Watch from here" }));
  return box;
}
function watchAt(t) {
  if (!live) return null;
  if (live.live && live.youtube && liveShift() !== null) return "https://www.youtube.com/watch?v=" + encodeURIComponent(live.youtube) + "&t=" + Math.max(0, Math.floor(t + liveShift())) + "s";
  if (!live.kick_src) return null;
  return "/dgg-dvr/watch.html?" + new URLSearchParams({ kick: live.kick_src, start: stream.start, title: stream.title, t: Math.max(0, Math.floor(t)) });
}
function drawTags() {
  const list = tags().sort((a, b) => a.t - b.t);
  const typing = document.activeElement, had = typing && typing.closest && typing.closest(".tag");
  const back = had && { id: had.dataset.id, field: typing.className, from: typing.selectionStart };
  $("rows").replaceChildren(...list.map((r) => {
    const box = el("div", { className: "tag" + (r.tick ? "" : " off") });
    box.dataset.id = r.id;
    const input = (cls, value, label, props = {}) => { const i = el("input", { className: cls, value, autocomplete: "off", ...props }); i.setAttribute("aria-label", label); return i; };
    const tick = input("tick", "", "Copy this row", { type: "checkbox", checked: r.tick });
    tick.onchange = () => { r.tick = tick.checked; target = null; save(); drawTags(); };
    const time = input("time", shown(r.t), "Time");
    time.onchange = () => {
      const t = parseClock(time.value);
      time.classList.toggle("bad", t === null);
      if (t !== null && t !== parseClock(shown(r.t))) { r.t = Math.max(0, t - shift()); save(); drawTags(); mark(); }
    };
    const subject = input("subject", r.subject, "Subject");
    subject.setAttribute("list", "subjects");
    // The list only offers what matches the text already there, so the field opens empty and keeps its value.
    subject.onfocus = () => { subject.placeholder = r.subject; subject.value = ""; };
    subject.oninput = () => { if (subject.value.trim()) { r.subject = subject.value; save(); } };
    subject.onblur = () => { subject.value = r.subject; };
    const topic = input("topic", r.topic, "Topic", { placeholder: "Topic" });
    topic.oninput = () => { r.topic = topic.value; save(); };
    topic.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { topic.blur(); $("lines").focus({ preventScroll: true }); } };
    const x = el("button", { type: "button", textContent: "×", title: "Remove this row", onclick: () => remove(r) });
    x.setAttribute("aria-label", "Remove this row");
    box.append(el("div", { className: "f" }, tick, time, subject, topic, x));
    box.addEventListener("focusin", () => activate(r.id));
    if (r.id === active) box.append(fine(r));
    return box;
  }));
  if (back) {
    const again = document.querySelector('[data-id="' + back.id + '"] .' + (back.field.split(" ")[0] || "f"));
    if (again && again.focus) { again.focus({ preventScroll: true }); if (back.from != null && again.className === "topic") again.setSelectionRange(back.from, back.from); }
  }
  drawCopy();
}
function remove(r) {
  store[stream.id] = tags().filter((x) => x !== r);
  save(); drawTags(); mark();
  const undo = el("button", { type: "button", textContent: "UNDO", onclick: () => {
    (store[stream.id] || (store[stream.id] = [])).push(r); $("undo")?.remove(); save(); drawTags(); mark();
  } });
  $("undo")?.remove();
  $("rows").after(el("p", { id: "undo", className: "muted" }, "Row removed. ", undo));
}

// ---------- copying: two pastes, as Length and the links between and after them are formulas ----------
const ticked = () => tags().filter((r) => r.tick).sort((a, b) => a.t - b.t);
const cellUrl = (cell) => { const s = live && live.chapters_sheet; return s && s.gid ? "https://docs.google.com/spreadsheets/d/" + s.id + "/edit#gid=" + s.gid + "&range=" + cell : null; };
function drawCopy() {
  const n = ticked().length, all = tags().length;
  $("empty").hidden = !!all; $("copy").hidden = !all;
  $("copy-times").disabled = $("copy-topics").disabled = $("done").disabled = !n;
  $("copy-times").textContent = "1. COPY " + n + (n === 1 ? " TIME" : " TIMES");
  $("copy-topics").textContent = "2. COPY " + n + (n === 1 ? " SUBJECT AND TOPIC" : " SUBJECTS AND TOPICS");
  const row = target || (live && live.chapters_sheet && live.chapters_sheet.next);
  for (const [id, col, what] of [["to-times", "C", "Timestamp"], ["to-topics", "E", "Subject"]]) {
    const url = row && cellUrl(col + row);
    $(id).replaceChildren(...(url ? ["paste in ", el("a", { href: url, target: "_blank", rel: "noopener", textContent: col + row }), ", if it's still the first empty row"] : ["paste in the " + what + " column"]));
  }
}
async function copy(text, said) {
  // Both copies go to the same row, even if the sheet is read again in between.
  if (!target && live && live.chapters_sheet) target = live.chapters_sheet.next;
  try { await navigator.clipboard.writeText(text); $("copied").textContent = said; }
  catch { $("copied").replaceChildren("The browser didn't allow copying. Copy it from here: ", el("textarea", { value: text, readOnly: true, rows: 4 })); }
  drawCopy();
}
$("copy-times").onclick = () => copy(timesText(ticked().map((r) => ({ t: r.t + shift() }))), "Times copied.");
$("copy-topics").onclick = () => {
  const rows = ticked(), blank = rows.filter((r) => !r.topic.trim()).length;
  copy(topicsText(rows), "Subjects and topics copied." + (blank ? " " + blank + (blank === 1 ? " has" : " have") + " no topic." : ""));
};
$("done").onclick = () => { for (const r of ticked()) r.tick = false; target = null; $("copied").textContent = ""; save(); drawTags(); };

// ---------- the sheet's state ----------
async function loadNow() {
  let d = null;
  try { const r = await fetch(NOW_URL, { cache: "no-store" }); if (r.ok) d = await r.json(); } catch {}
  // Only when it's about the stream that's open: its Kick recording's id is in the stream's.
  const rec = d && d.kick_src && /\/([\w-]+)\/media\//.exec(d.kick_src);
  const mine = rec && stream && stream.id === "kick-" + rec[1] ? d : null;
  if (!d && live) return; // no answer: keep what we had
  live = mine;
  const note = sheetNote(live, Date.now() / 1000), box = $("sheet");
  box.hidden = !note;
  if (note) {
    box.classList.toggle("warn", note.warn);
    const buttons = [];
    if (note.copy) buttons.push(el("button", { type: "button", textContent: "COPY LIVE LINK", onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(note.copy); b.textContent = "COPIED"; } catch { b.textContent = note.copy; } } }));
    const url = cellUrl(note.cell || "A" + (live.chapters_sheet ? live.chapters_sheet.row : 1));
    box.replaceChildren(el("p", {}, note.text, ...(url ? [" ", el("a", { href: url, target: "_blank", rel: "noopener", textContent: note.cell ? "Open " + note.cell : "Open the sheet" })] : [])), ...buttons);
  }
  const off = liveShift();
  $("clockbox").hidden = off === null || Math.abs(off) < 1;
  $("clock").value = onLive() ? "live" : "kick";
  drawLines(); if (!$("rows").contains(document.activeElement)) drawTags(); else drawCopy();
}
$("clock").onchange = () => { clockPick = $("clock").value; drawLines(); drawTags(); };

// ---------- streams ----------
function status() {
  if (!stream) { $("status").textContent = "No streams yet. Destiny's streams show up here while he's live on Kick."; return; }
  if (worker && !worker.up) { $("status").textContent = "The transcript has stopped" + (worker.lastSeen ? " since " + new Date(worker.lastSeen).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "") + ". Lines will catch up when it's back."; return; }
  const last = Math.max(0, ...[...pieces.values()].map((p) => p.t));
  $("status").textContent = !stream.live ? "This stream has ended."
    : stream.start && last ? "Live. The transcript is about " + Math.max(0, Math.round(Date.now() / 1000 - stream.start - last)) + " seconds behind." : "Live.";
}
async function loadStreams() {
  const d = await get("/api/tag/streams");
  streams = d.streams; worker = d.worker;
  $("stream").replaceChildren(...streams.map((s) => el("option", { value: s.id,
    textContent: (s.live ? "Live: " : s.start ? new Date(s.start * 1000).toLocaleDateString([], { day: "numeric", month: "short" }) + ": " : "") + (s.title || "Untitled") })));
  const again = stream && streams.find((s) => s.id === stream.id);
  if (again) { stream = again; $("stream").value = again.id; }
  else if (streams.length) await open(streams.find((s) => s.id === new URLSearchParams(location.search).get("stream")) || streams[0]);
  status();
}
async function open(s) {
  const mine = ++loading;
  stream = s; $("stream").value = s.id;
  pieces = new Map(); cursor = 0; items = []; live = null; clockPick = null; active = null; target = null; follow = s.live;
  $("undo")?.remove(); $("copied").textContent = ""; $("sheet").hidden = true; $("clockbox").hidden = true; $("now").hidden = true;
  $("lines").replaceChildren(); $("lines").scrollTop = 0; $("status").textContent = "Loading…";
  history.replaceState(null, "", "?stream=" + encodeURIComponent(s.id));
  drawTags();
  await more(mine);
  if (mine !== loading) return;
  await loadNow(); status();
}
/** New lines of the open stream since the cursor. A piece sent again replaces its line. */
async function more(mine) {
  let got = 0;
  for (let on = true; on;) {
    const d = await get("/api/tag/lines?stream=" + encodeURIComponent(stream.id) + "&since=" + cursor);
    if (mine !== loading) return;
    for (const l of d.lines) pieces.set(l.piece, l);
    got += d.lines.length; cursor = d.next; on = d.more;
  }
  if (got) drawLines();
}
$("stream").onchange = () => open(streams.find((s) => s.id === $("stream").value)).catch(failed);
const failed = (e) => { $("status").textContent = "Couldn't reach the server (" + e.message + "). Trying again."; };

let tick = 0;
async function poll() {
  try {
    if (!document.hidden) {
      tick++;
      if (!stream || tick % 8 === 0) await loadStreams();
      if (stream && stream.live) { await more(loading); status(); }
      if (stream && tick % 15 === 0) await loadNow();
    }
  } catch (e) { failed(e); }
  setTimeout(poll, 4000);
}
$("subjects").append(...SUBJECTS.map((s) => el("option", { value: s })));
loadStreams().catch(failed).finally(() => setTimeout(poll, 4000));
