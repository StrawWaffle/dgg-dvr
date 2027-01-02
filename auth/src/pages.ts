// The sign-in page and the admin page: plain HTML, the DVR's colours, no framework.
import type { Viewer } from "./auth.ts";

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const STYLE = `
:root { color-scheme: dark; --bg: #0e0f10; --raised: #17191b; --line: #2a2d30; --text: #e6e2d8; --muted: #9a968c; --vfd: #7fe3c4; --warn: #f0b04a; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
main { max-width: 880px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font: 600 20px/1.2 ui-monospace, monospace; letter-spacing: .04em; margin: 0 0 16px; }
h2 { font: 600 15px/1.2 ui-monospace, monospace; letter-spacing: .04em; margin: 32px 0 8px; color: var(--muted); }
p { margin: 0 0 12px; }
a { color: var(--vfd); }
.muted { color: var(--muted); }
.err { color: var(--warn); }
code { font: 13px ui-monospace, monospace; }
button, .btn { display: inline-block; padding: 8px 14px; background: var(--raised); color: var(--text); border: 1px solid var(--line);
  border-radius: 4px; font: 600 13px/1 ui-monospace, monospace; letter-spacing: .04em; cursor: pointer; text-decoration: none; }
button:hover, .btn:hover { border-color: var(--vfd); }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 16px 0; }
input { padding: 7px 10px; background: var(--raised); color: var(--text); border: 1px solid var(--line); border-radius: 4px; font: inherit; }
input:focus { outline: none; border-color: var(--vfd); }
select { padding: 7px 10px; background: var(--raised); color: var(--text); border: 1px solid var(--line); border-radius: 4px; font: inherit; }
td select { padding: 3px 6px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { color: var(--muted); font-weight: 500; }
td button { padding: 4px 8px; }
.scroll { overflow-x: auto; }
`;

/** What signing in keeps, on every version of the sign-in page. */
const PRIVACY = `<h2>PRIVACY</h2>
<p class="muted">Signing in keeps your destiny.gg user ID and username, when you first and last signed in, and a cookie,
<code>dvr_session</code>, for 30 days or until you sign out. Your browser also remembers that you may search
(<code>dvr:said</code>), so the overview knows to show the search. Nothing from destiny.gg beyond your name and ID is asked for or kept.
The site's admins see who has signed in. The tagging page keeps the rows you make in your browser
(<code>dvr:tags</code>), not on the server, and your volume there (<code>dvr:tagvideo</code>); its video comes from Kick, or from YouTube once
Kick has deleted it, so they see your IP address. Signing out ends the session; to have your record removed, write to
<a href="mailto:strawwaffle.dev@proton.me">strawwaffle.dev@proton.me</a>.</p>
<p class="muted">Without signing in, each stream's transcript can still be read in its player, up to 20 different streams an hour from
one address. To count that, the server holds your IP address and which transcripts you opened, in memory only, for an hour.
More on the <a href="/privacy/#dgg-dvr">privacy page</a>.</p>`;

export function shell(title: string, body: string, script = "", style = "", module = false): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)}</title><style>${STYLE}${style}</style></head>
<body><main>${body}</main>${script ? `<script${module ? ' type="module"' : ""}>${script}</script>` : ""}</body></html>`;
}

/** The overview shows the transcript search when this browser has dvr:said (../src/lib/access.ts),
 * and checks /me before trusting it. */
const remember = (on: boolean, admin = false) => `try { ${on ? `localStorage.setItem("dvr:said", "${admin ? "all" : "1"}")` : `localStorage.removeItem("dvr:said")`} } catch {}`;

/** Back from destiny.gg: marks the browser (or clears the mark), then goes on, so the overview
 * shows the search straight after the first sign-in. */
export function signedInPage(next: string, allowed: boolean, admin = false): string {
  return shell("DGG DVR · Signed in", `<p>Signed in. <a href="${esc(next)}">Continue</a></p>`,
    `${remember(allowed, admin)} location.replace(${JSON.stringify(next)});`);
}

export function signInPage(base: string, v: Viewer | null, error: string): string {
  const err = error ? `<p class="err">${esc(error)}</p>` : "";
  if (!v) {
    return shell("DGG DVR · Sign in", `<h1>DGG DVR · SIGN IN</h1>${err}
<p>The search of what was said on Destiny's streams is open to the people the site's admin gives search access. Sign in with your destiny.gg account to use it.</p>
<div class="row"><a class="btn" href="${base}/login?next=${encodeURIComponent("/dgg-dvr/")}">SIGN IN WITH DESTINY.GG</a></div>
${PRIVACY}`, remember(false));
  }
  const out = `<form method="post" action="${base}/logout"><button type="submit">SIGN OUT</button></form>`;
  const adminLink = (v.editor ? `<a class="btn" href="${base}/tag">TAG A STREAM</a>` : "") + (v.admin ? `<a class="btn" href="${base}/admin">ADMIN</a>` : "");
  if (v.allowed) {
    return shell("DGG DVR · Signed in", `<h1>DGG DVR · SIGNED IN</h1>${err}
<p>Signed in as <b>${esc(v.username)}</b>. The overview's search box searches what was said on stream for you.${v.editor ? " You can also open the tagging page for the Last Week on Destiny sheet." : ""}</p>
<div class="row"><a class="btn" href="/dgg-dvr/">OPEN DGG DVR</a>${adminLink}${out}</div>${PRIVACY}`, remember(true, v.admin));
  }
  return shell("DGG DVR · Signed in", `<h1>DGG DVR · SIGNED IN</h1>${err}
<p>Signed in as <b>${esc(v.username)}</b>, but this account doesn't have search access. Ask the site's admin to give <b>${esc(v.username)}</b> search access.</p>
<div class="row"><a class="btn" href="/dgg-dvr/">OPEN DGG DVR</a>${out}</div>${PRIVACY}`, remember(false));
}

export function adminPage(base: string, v: Viewer): string {
  return shell("DGG DVR · Admin", `<h1>DGG DVR · ACCESS</h1>
<p class="muted">Signed in as ${esc(v.username)} (admin), destiny.gg user id <code>${esc(v.dggId)}</code>. People with search access can search what was said on Destiny's own streams, on YouTube and Kick. An LWOD editor can also open the <a href="${base}/tag">tagging page</a>, which shows the live transcript of Destiny's own streams. Neither makes them an admin. Admins are set on the server by destiny.gg user id (<code>ADMIN_DGG_USER_IDS</code>), and only they also search the embedded channels' streams and see those channels' live transcripts.</p>
<p class="muted">Give access by destiny.gg username; their first sign-in ties it to their account, so renaming keeps it and someone taking the old name later doesn't get it. Taking it away counts at once.</p>
<form id="add" class="row"><input id="name" placeholder="destiny.gg username" aria-label="destiny.gg username" required autocomplete="off">
<input id="note" placeholder="note (optional)" aria-label="Note" autocomplete="off">
<select id="role" aria-label="Role"><option value="search">Search access</option><option value="editor">LWOD editor</option></select><button type="submit">GIVE ACCESS</button><span id="msg" class="err" role="status"></span></form>
<h2>WITH ACCESS</h2><div class="scroll"><table><thead><tr><th>Username</th><th>Role</th><th>Account</th><th>Note</th><th>Added</th><th></th></tr></thead><tbody id="list"></tbody></table></div>
<h2>RECENT SIGN-INS</h2><div class="scroll"><table><thead><tr><th>Username</th><th>User id</th><th>First</th><th>Last</th><th></th></tr></thead><tbody id="users"></tbody></table></div>
<h2>ROOMS</h2><p class="muted">Anyone signed in with destiny.gg can make a room to watch together. This shows who's in the open ones and who left in the past ten minutes, never what they said. A ban from hosting still lets someone join; a ban from rooms keeps them out of all of them, at once.</p>
<div id="rooms"></div>
<form id="roomban" class="row"><input id="rname" placeholder="username or IP address" aria-label="destiny.gg username or IP address" required autocomplete="off"><select id="rlevel" aria-label="Ban from"><option value="join">Ban from rooms</option><option value="host">Ban from hosting</option></select><input id="rnote" placeholder="why (optional)" aria-label="Why" autocomplete="off"><button type="submit">BAN</button><span id="rmsg" class="err" role="status"></span></form>
<p class="muted">An IP ban lasts 30 days and covers everyone on that connection: a household, sometimes a whole school or phone network. The address itself isn't kept, only a scrambled form that recognises it.</p>
<div class="scroll"><table><thead><tr><th>Who</th><th>Banned from</th><th>Why</th><th>Added</th><th></th></tr></thead><tbody id="roombans"></tbody></table></div>
<h2>STREAM LIMIT</h2><p id="limit" class="muted"></p>
<h2>API TOKENS</h2>
<p class="muted">For scripts and agents reading the live transcripts: send <code>Authorization: Bearer &lt;token&gt;</code>. A token is shown once, works while its maker is an admin, and can't make or remove tokens.</p>
<form id="mint" class="row"><input id="tname" placeholder="what it's for" aria-label="Token name" required autocomplete="off"><button type="submit">MAKE TOKEN</button></form>
<p id="minted" class="err" role="status"></p>
<div class="scroll"><table><thead><tr><th>Name</th><th>Made</th><th>Last used</th><th></th></tr></thead><tbody id="tokens"></tbody></table></div>
<div class="row"><a class="btn" href="${base}/tag">TAGGING</a><a class="btn" href="${base}/live">LIVE TRANSCRIPTS</a><a class="btn" href="${base}/">BACK</a></div>`, ADMIN_SCRIPT.replaceAll("__BASE__", JSON.stringify(base)));
}

/** The live transcripts as they come, one stream at a time; for admins (live.ts). */
export function livePage(base: string, v: Viewer): string {
  return shell("DGG DVR · Live", `<h1>DGG DVR · LIVE</h1>
<div class="tabs" id="tabs" role="tablist"></div>
<p id="status" class="muted" role="status">Loading…</p>
<div id="lines" class="lines" tabindex="0" aria-live="off"></div>
<div class="row"><button id="now" type="button" hidden>BACK TO NOW</button><a class="btn" id="txt" href="#" hidden>PLAIN TEXT</a></div>
<h2>API</h2>
<p class="muted">With a token from the <a href="${base}/admin">admin page</a>:</p>
<pre class="api">GET ${base}/api/live/streams                  streams, live ones first
GET ${base}/api/live/lines?since=&lt;next&gt;         new lines from every stream; carry on with the reply's next
GET ${base}/api/live/lines?stream=&lt;id&gt;&amp;tail=200  a stream's last 200 lines
GET ${base}/api/live/text?stream=&lt;id&gt;           one stream as plain text
A line is one caption piece: {id, stream, piece, t, at, text, w}. t is seconds into the stream, at the unix time, w each word's time in tenths of a second from t.
A piece can come again, corrected: replace the earlier line with the same stream and piece.</pre>
<div class="row"><a class="btn" href="${base}/admin">ADMIN</a><a class="btn" href="${base}/">BACK</a></div>
<p class="muted">Signed in as ${esc(v.username)}.</p>`, LIVE_SCRIPT.replaceAll("__BASE__", JSON.stringify(base)), LIVE_STYLE);
}

const LIVE_STYLE = `
main { max-width: 1100px; }
.tabs { display: flex; flex-wrap: wrap; gap: 0 16px; border-bottom: 1px solid var(--line); margin-bottom: 8px; }
.tabs button { background: none; border: 0; border-bottom: 2px solid transparent; border-radius: 0; padding: 8px 2px; color: var(--muted); font: 600 13px/1.2 ui-monospace, monospace; }
.tabs button[aria-selected="true"] { color: var(--text); border-bottom-color: var(--vfd); }
.tabs button .off { color: var(--muted); font-weight: 400; }
.lines { height: 60vh; overflow-y: auto; border: 1px solid var(--line); background: var(--raised); padding: 8px 0; }
.line { display: grid; grid-template-columns: 9ch 7ch 1fr; gap: 12px; padding: 2px 12px; }
.line time { color: var(--muted); font: 13px/1.5 ui-monospace, monospace; }
.line.new { color: var(--vfd); }
pre.api { font: 13px/1.5 ui-monospace, monospace; color: var(--muted); white-space: pre-wrap; margin: 0 0 12px; }
@media (max-width: 600px) { .line { grid-template-columns: 7ch 1fr; } .line .wall { display: none; } }
`;

const LIVE_SCRIPT = `
const base = __BASE__;
const $ = (id) => document.getElementById(id);
const streams = new Map();     // id -> stream
const lines = new Map();       // stream -> Map(piece -> line)
let cursor = 0, current = null, follow = true, streamsAt = 0;
const clock = (t) => { t = Math.floor(t); return Math.floor(t / 3600) + ":" + String(Math.floor(t / 60) % 60).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0"); };
const wall = (at) => at ? new Date(at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
async function get(path) {
  const r = await fetch(base + path, { cache: "no-store" });
  if (r.status === 403) { location.href = base + "/"; throw new Error("signed out"); }
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
function keep(l) {
  if (!lines.has(l.stream)) lines.set(l.stream, new Map());
  lines.get(l.stream).set(l.piece, l);
}
function row(l) {
  const d = document.createElement("div");
  d.className = "line"; d.dataset.piece = l.piece;
  const a = document.createElement("time"); a.textContent = clock(l.t);
  const w = document.createElement("time"); w.className = "wall"; w.textContent = wall(l.at);
  const s = document.createElement("span"); s.textContent = l.text;
  d.append(a, w, s);
  return d;
}
/** Puts a line in the open stream's list, in piece order, replacing a piece sent before. */
function place(l, fresh) {
  const box = $("lines");
  const r = row(l);
  if (fresh) { r.classList.add("new"); setTimeout(() => r.classList.remove("new"), 4000); }
  const old = box.querySelector('[data-piece="' + l.piece + '"]');
  if (old) return old.replaceWith(r);
  let after = box.lastElementChild;
  while (after && Number(after.dataset.piece) > l.piece) after = after.previousElementSibling;
  after ? after.after(r) : box.prepend(r);
}
function tabs() {
  const box = $("tabs");
  box.replaceChildren(...[...streams.values()].map((s) => {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(s.id === current));
    b.textContent = s.channel + " ";
    if (!s.live) { const o = document.createElement("span"); o.className = "off"; o.textContent = "(ended)"; b.append(o); }
    b.title = s.title || "";
    b.onclick = () => open(s.id);
    return b;
  }));
  if (!streams.size) box.textContent = "";
}
async function open(id) {
  current = id; follow = true;
  history.replaceState(null, "", "?stream=" + encodeURIComponent(id));
  tabs();
  $("lines").replaceChildren();
  const d = await get("/api/live/lines?stream=" + encodeURIComponent(id) + "&tail=400");
  for (const l of d.lines) { keep(l); place(l, false); }
  $("txt").href = base + "/api/live/text?stream=" + encodeURIComponent(id); $("txt").hidden = false;
  toBottom(); status();
}
function toBottom() { const b = $("lines"); b.scrollTop = b.scrollHeight; $("now").hidden = true; }
function status(worker) {
  const s = streams.get(current);
  if (worker && !worker.up) { $("status").textContent = "The worker on the home server hasn't been heard from" + (worker.lastSeen ? " since " + new Date(worker.lastSeen).toLocaleString() : "") + "."; return; }
  if (!s) { $("status").textContent = streams.size ? "" : "Nothing followed yet. Streams appear here when Destiny or one of chat's top Kick embeds is live."; return; }
  const m = lines.get(s.id), last = m && m.size ? Math.max(...[...m.values()].map((l) => l.t)) : null;
  const behind = s.live && s.start && last != null ? Math.round(Date.now() / 1000 - (s.start + last)) : null;
  $("status").textContent = s.channel + ": " + (s.title || "") + (s.live ? behind != null ? " · " + behind + " s behind live" : " · live" : " · ended");
}
let lastWorker = null;
async function loadStreams() {
  const d = await get("/api/live/streams");
  streams.clear();
  for (const s of d.streams) streams.set(s.id, s);
  lastWorker = d.worker; streamsAt = Date.now();
  if (!current || !streams.has(current)) {
    const asked = new URLSearchParams(location.search).get("stream");
    const pick = streams.get(asked) || [...streams.values()].find((s) => s.live && s.source === "destiny") || [...streams.values()].find((s) => s.live) || streams.values().next().value;
    if (pick) await open(pick.id);
  }
  tabs(); status(lastWorker);
}
async function poll() {
  try {
    if (Date.now() - streamsAt > 30000) await loadStreams();
    let more = true;
    while (more) {
      const d = await get("/api/live/lines?since=" + cursor);
      for (const l of d.lines) {
        if (!streams.has(l.stream)) streamsAt = 0; // a stream this page hasn't seen: list again next time
        keep(l);
        if (l.stream === current) place(l, true);
      }
      cursor = d.next; more = d.more;
    }
    if (follow) toBottom();
    status(lastWorker);
  } catch (e) { $("status").textContent = "Couldn't reach the server (" + e.message + "). Trying again."; }
  setTimeout(poll, 4000);
}
$("lines").addEventListener("scroll", () => {
  const b = $("lines"), atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 24;
  follow = atEnd; $("now").hidden = atEnd;
});
$("now").onclick = () => { follow = true; toBottom(); };
(async () => {
  // Start the cursor at the newest line: what came before is loaded per stream (tail).
  cursor = (await get("/api/live/lines?since=" + Number.MAX_SAFE_INTEGER)).next;
  await loadStreams();
  poll();
})().catch((e) => { $("status").textContent = "Couldn't load: " + e.message; });
`;

const ADMIN_SCRIPT = `
const base = __BASE__;
const $ = (id) => document.getElementById(id);
const when = (t) => t ? new Date(t).toLocaleString() : "";
const cell = (text) => { const td = document.createElement("td"); td.textContent = text; return td; };
async function call(path, body) {
  const r = await fetch(base + path, body ? { method: "POST", headers: { "Content-Type": "application/json", "X-DVR": "1" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
async function load() {
  const d = await call("/api/admin");
  $("list").replaceChildren(...d.list.map((w) => {
    const tr = document.createElement("tr");
    const account = !w.dggId ? "not signed in yet" : w.current && w.current.toLowerCase() !== w.username.toLowerCase() ? "now " + w.current : "signed in " + when(w.lastSeen);
    const role = document.createElement("td"), pick = $("role").cloneNode(true);
    pick.removeAttribute("id"); pick.value = w.role;
    pick.onchange = async () => { try { await call("/api/whitelist/role", { id: w.id, role: pick.value }); } catch (e) { $("msg").textContent = e.message; } load(); };
    role.append(pick);
    tr.append(cell(w.username), role, cell(account), cell(w.note), cell(when(w.addedAt) + " by " + w.addedBy));
    const td = document.createElement("td"), b = document.createElement("button");
    b.textContent = "TAKE AWAY";
    b.onclick = async () => { if (!confirmRemove(b, "TAKE AWAY")) return; await call("/api/whitelist/remove", { id: w.id }); load(); };
    td.append(b); tr.append(td);
    return tr;
  }));
  if (!d.list.length) $("list").innerHTML = '<tr><td colspan="6" class="muted">Nobody yet. Admins always have it.</td></tr>';
  $("users").replaceChildren(...d.users.map((u) => {
    const tr = document.createElement("tr");
    tr.append(cell(u.username), cell(u.dggId), cell(when(u.firstSeen)), cell(when(u.lastSeen)));
    const td = document.createElement("td");
    if (u.admin) td.textContent = "admin";
    else if (u.role) td.textContent = u.role === "editor" ? "LWOD editor" : "search access";
    else { const b = document.createElement("button"); b.textContent = "GIVE SEARCH ACCESS"; b.onclick = () => add(u.username, "", "search"); td.append(b); }
    tr.append(td);
    return tr;
  }));
  $("limit").textContent = "Visitors without search access may read " + d.limit.perHour + " streams' transcripts an hour (per IP). In the past day " + d.limit.refusedIps + " IPs were turned away " + d.limit.refused + " times.";
}
// Two clicks to remove: the first arms the button.
function confirmRemove(b, label = "REMOVE") {
  if (b.dataset.armed) return true;
  b.dataset.armed = "1"; b.textContent = "SURE?";
  setTimeout(() => { delete b.dataset.armed; b.textContent = label; }, 3000);
  return false;
}
async function add(username, note, role) {
  $("msg").textContent = "";
  try { await call("/api/whitelist", { username, note, role }); $("name").value = ""; $("note").value = ""; load(); }
  catch (e) { $("msg").textContent = e.message; }
}
$("add").onsubmit = (e) => { e.preventDefault(); add($("name").value, $("note").value, $("role").value); };
load().catch((e) => { $("msg").textContent = "Couldn't load: " + e.message; });
async function roomBans() {
  const d = await call("/api/rooms");
  const ban = async (b, label, body) => { if (!confirmRemove(b, label)) return; $("rmsg").textContent = ""; try { await call("/api/rooms/ban", body); } catch (e) { $("rmsg").textContent = e.message; } roomBans(); };
  const key = (label, body) => { const b = document.createElement("button"); b.textContent = label; b.onclick = () => ban(b, label, body); return b; };
  $("rooms").replaceChildren(...d.rooms.map((r) => {
    const box = document.createElement("div"), a = document.createElement("a"), t = document.createElement("table");
    a.href = "/dgg-dvr/watch.html?" + r.tape; a.textContent = "Watching " + (new URLSearchParams(r.tape).get("title") || new URLSearchParams(r.tape).get("v") || "a Kick recording"); a.target = "_blank";
    t.append(...r.people.map((p) => {
      const tr = document.createElement("tr"), td = document.createElement("td"), who = { room: r.id, person: p.id };
      tr.append(cell(p.name), cell([p.host ? "host" : "", p.guest ? "guest" : "signed in", p.here ? "" : "left"].filter(Boolean).join(", ")));
      if (!p.guest) td.append(key("BAN FROM ROOMS", { ...who, what: "account" }), " ");
      td.append(key("BAN IP 30 DAYS", { ...who, what: "ip" }));
      tr.append(td); return tr;
    }));
    box.className = "scroll"; box.append(a, t); return box;
  }));
  if (!d.rooms.length) $("rooms").innerHTML = '<p class="muted">No rooms are open.</p>';
  const row = (who, from, w, body) => {
    const tr = document.createElement("tr"), td = document.createElement("td"), b = document.createElement("button");
    tr.append(cell(who), cell(from), cell(w.note), cell(when(w.addedAt) + " by " + w.addedBy));
    b.textContent = "LIFT BAN";
    b.onclick = async () => { if (!confirmRemove(b, "LIFT BAN")) return; await call("/api/rooms/unban", body); roomBans(); };
    td.append(b); tr.append(td); return tr;
  };
  $("roombans").replaceChildren(
    ...d.accounts.map((w) => row(w.username + (w.current && w.current !== w.username ? " (now " + w.current + ")" : ""), w.level === "join" ? "rooms" : "hosting", w, { dggId: w.dggId })),
    ...d.ips.map((w) => row(w.who + " (IP)", "rooms, until " + new Date(w.expiresAt).toLocaleDateString(), w, { hash: w.hash })));
  if (!d.accounts.length && !d.ips.length) $("roombans").innerHTML = '<tr><td colspan="5" class="muted">Nobody.</td></tr>';
}
$("roomban").onsubmit = async (e) => {
  e.preventDefault(); $("rmsg").textContent = "";
  const who = $("rname").value.trim(), ip = /[.:]/.test(who);
  try { await call("/api/rooms/ban", { ...(ip ? { ip: who } : { username: who, level: $("rlevel").value }), note: $("rnote").value }); $("rname").value = $("rnote").value = ""; roomBans(); }
  catch (err) { $("rmsg").textContent = err.message; }
};
roomBans().catch(() => {});
async function tokens() {
  const d = await call("/api/tokens");
  $("tokens").replaceChildren(...d.tokens.map((t) => {
    const tr = document.createElement("tr");
    tr.append(cell(t.name), cell(when(t.createdAt)), cell(t.lastUsed ? when(t.lastUsed) : "never"));
    const td = document.createElement("td"), b = document.createElement("button");
    b.textContent = "REMOVE";
    b.onclick = async () => { if (!confirmRemove(b)) return; await call("/api/tokens/remove", { id: t.id }); tokens(); };
    td.append(b); tr.append(td);
    return tr;
  }));
  if (!d.tokens.length) $("tokens").innerHTML = '<tr><td colspan="4" class="muted">None yet.</td></tr>';
}
$("mint").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const r = await call("/api/tokens", { name: $("tname").value });
    $("tname").value = "";
    $("minted").textContent = "Copy it now, it won't be shown again: " + r.token;
    tokens();
  } catch (err) { $("minted").textContent = err.message; }
};
tokens().catch(() => {});
`;
