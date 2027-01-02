// Suggested rows on the tagging page (suggest.ts): in time order between the editor's own rows, to add, change or
// leave out. Comes after tag-client.js, in the same script, and wraps its drawTags, open and more.
let sug = null, sugOpen = null, sugUndo = null, sugAsked = 0; // { rows, upto } of the open stream; the one opened; the last one left out
let sugKept = {}; // what's left out, kept in this browser like the rows: { stream id: [suggestion id] }
try { sugKept = JSON.parse(localStorage.getItem("dvr:suggest")) || {}; } catch {}
const sugOut = () => new Set((stream && sugKept[stream.id]) || []);
const sugLeft = () => {
  if (!sug) return [];
  const used = new Set(tags().map((r) => r.from).filter(Boolean)), out = sugOut();
  return sug.rows.filter((s) => !used.has(s.id) && !out.has(s.id));
};
function sugSave(out) {
  sugKept[stream.id] = [...out];
  try { localStorage.setItem("dvr:suggest", JSON.stringify(sugKept)); } catch {}
}
const sugBox = (id) => document.querySelector('.sug[data-sug="' + id + '"]');
function sugAdd(list, topic) {
  const rows = store[stream.id] || (store[stream.id] = []);
  let id = null;
  for (const s of list) rows.push({ id: id = crypto.randomUUID(), t: s.t, subject: s.subject, topic: topic ?? s.topic, tick: true, from: s.id, voice: s.voice });
  sugOpen = null; save(); drawTags();
  if (list.length === 1) { activate(id); document.querySelector('[data-id="' + id + '"] .topic')?.focus({ preventScroll: true }); }
}
function sugDrop(s) {
  const left = sugLeft(), next = left[left.indexOf(s) + 1];
  const out = sugOut(); out.add(s.id); sugSave(out); sugUndo = s.id;
  if (sugOpen === s.id) sugOpen = next ? next.id : null;
  drawTags();
  (next ? sugBox(next.id)?.querySelector(".what") : $("sugundo"))?.focus({ preventScroll: true });
}
/** The transcript at a time. */
function sugGo(t) {
  let on = -1;
  items.forEach((i, n) => { if (i.label === undefined && i.t <= t + 0.05) on = n; });
  const e = $("lines").children[Math.max(0, on)];
  if (!e) return;
  follow = false; $("lines").scrollTop = e.offsetTop - 60;
  [...$("lines").children].forEach((x) => x.classList.toggle("on", x === e));
}
function sugRow(s) {
  const isOpen = sugOpen === s.id, box = el("div", { className: "sug" + (isOpen ? " open" : "") });
  box.dataset.sug = s.id;
  const what = el("button", { type: "button", className: "what", onclick: () => {
    sugOpen = isOpen ? null : s.id; drawTags();
    if (!isOpen) sugGo(s.t);
    sugBox(s.id)?.querySelector(".what").focus({ preventScroll: true });
  } }, el("time", { textContent: shown(s.t) }), el("span", {}, el("b", { textContent: s.subject }), " " + (s.topic || "no topic found") + (s.sure ? "" : " · check")));
  what.setAttribute("aria-expanded", String(isOpen));
  const name = s.subject + " at " + shown(s.t);
  const add = el("button", { type: "button", textContent: "ADD", onclick: () => sugAdd([s]) }), no = el("button", { type: "button", textContent: "×", title: "Leave it out", onclick: () => sugDrop(s) });
  add.setAttribute("aria-label", "Add " + name); no.setAttribute("aria-label", "Leave out " + name);
  box.append(el("div", { className: "s" }, what, add, no));
  if (isOpen) {
    const named = s.voice == null ? [] : tags().filter((r) => r.voice === s.voice && r.topic.trim()).map((r) => r.topic.trim());
    const options = [...new Set([...named, ...s.options])].filter((o) => o !== s.topic);
    const more = el("div", { className: "more" }, ...s.why.map((w) => el("p", { textContent: w + "." })));
    if (named.length) more.append(el("p", { textContent: "The same voice as in your row “" + named[0] + "”." }));
    if (options.length) more.append(el("p", { className: "muted", textContent: "Add with another topic:" }), el("div", { className: "opts" }, ...options.map((o) => el("button", { type: "button", textContent: o, onclick: () => sugAdd([s], o) }))));
    const url = watchAt(s.t);
    if (url) more.append(el("a", { href: url, target: "_blank", rel: "noopener", textContent: "Watch from here" }));
    box.append(more);
  }
  return box;
}
const sugBar = el("div", { id: "sugbar", hidden: true });
$("rows").before(sugBar);

const plainDrawTags = drawTags;
drawTags = function () {
  const top = $("rows").scrollTop, left = sugLeft(), has = !!(sug && sug.rows.length);
  const was = document.activeElement?.closest?.(".sug"), cls = was && document.activeElement.className; // drawn anew below
  plainDrawTags();
  sugBar.hidden = !has; $("rows").classList.toggle("withsug", has);
  if (!has) { $("empty").textContent = "Click a line of the transcript to add a row at its time. Rows are saved in this browser only."; return; }
  const all = [...tags().map((r) => [r.t, 0, document.querySelector('.tag[data-id="' + r.id + '"]')]), ...left.map((s) => [s.t, 1, sugRow(s)])]
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]).filter(Boolean);
  // The row being typed in isn't moved: the others go around it.
  const mine = document.activeElement?.closest?.(".tag"), at = all.indexOf(mine);
  all.forEach((e, n) => { if (at >= 0 && n < at) mine.before(e); else if (e !== mine) $("rows").append(e); });
  $("rows").scrollTop = top;
  if (was) { const b = sugBox(was.dataset.sug); (cls === "what" ? b?.querySelector(".what") : b?.querySelector(".s > button:not(.what)"))?.focus({ preventScroll: true }); }
  const sure = left.filter((s) => s.sure && s.topic), out = sugOut(), gone = sug.rows.filter((s) => out.has(s.id)).length;
  sugBar.replaceChildren(
    el("span", { textContent: left.length + (left.length === 1 ? " suggestion" : " suggestions") + " left" + (stream.live ? ", up to " + shown(sug.upto) : "") }),
    ...(sure.length ? [el("button", { type: "button", textContent: "ADD THE " + sure.length + " SURE ONES", onclick: () => sugAdd(sure) })] : []),
    ...(sugUndo && sugOut().has(sugUndo) ? [el("button", { type: "button", id: "sugundo", textContent: "UNDO LEAVING OUT", onclick: () => { const o = sugOut(); o.delete(sugUndo); sugSave(o); sugUndo = null; drawTags(); } })] : []),
    ...(gone > 1 || (gone && !out.has(sugUndo)) ? [el("button", { type: "button", textContent: "BRING BACK " + (gone === 1 ? "THE ONE" : "ALL " + gone) + " LEFT OUT", onclick: () => { sugSave([]); sugUndo = null; drawTags(); } })] : []));
  $("empty").textContent = "Add a suggestion, or click a line of the transcript to make a row yourself. Suggestions are guesses by a program: check them. Rows are saved in this browser only.";
};
async function sugLoad(s) {
  sugAsked = Date.now();
  let d = null;
  try { d = await get("/api/tag/suggestions?stream=" + encodeURIComponent(s.id)); } catch { return; } // the page works without them
  if (!stream || stream.id !== s.id || (sug && sug.updated === d.updated)) return;
  sug = d; drawTags();
}
const plainOpen = open;
open = async function (s) { sug = null; sugOpen = sugUndo = null; await plainOpen(s); if (stream && stream.id === s.id) await sugLoad(s); };
const plainMore = more;
more = async function (mine) { await plainMore(mine); if (stream && stream.live && sug && Date.now() - sugAsked > 60_000) await sugLoad(stream); };
