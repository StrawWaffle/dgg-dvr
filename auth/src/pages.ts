// The sign-in page and the admin page: plain HTML, the DVR's colours, no framework.
import type { Viewer } from "./auth.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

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
The site's admins see who has signed in. Signing out ends the session; to have your record removed, write to
<a href="mailto:strawwaffle.dev@proton.me">strawwaffle.dev@proton.me</a>.</p>
<p class="muted">Without signing in, each stream's transcript can still be read in its player, up to 20 different streams an hour from
one address. To count that, the server holds your IP address and which transcripts you opened, in memory only, for an hour.
More on the <a href="/privacy/#dgg-dvr">privacy page</a>.</p>`;

function shell(title: string, body: string, script = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

/** The overview shows the transcript search when this browser has dvr:said (../src/lib/access.ts),
 * and checks /me before trusting it. */
const remember = (on: boolean) => `try { ${on ? `localStorage.setItem("dvr:said", "1")` : `localStorage.removeItem("dvr:said")`} } catch {}`;

/** Back from destiny.gg: marks the browser (or clears the mark), then goes on, so the overview
 * shows the search straight after the first sign-in. */
export function signedInPage(next: string, allowed: boolean): string {
  return shell("DGG DVR · Signed in", `<p>Signed in. <a href="${esc(next)}">Continue</a></p>`,
    `${remember(allowed)} location.replace(${JSON.stringify(next)});`);
}

export function signInPage(base: string, v: Viewer | null, error: string): string {
  const err = error ? `<p class="err">${esc(error)}</p>` : "";
  if (!v) {
    return shell("DGG DVR · Sign in", `<h1>DGG DVR · SIGN IN</h1>${err}
<p>The search of what was said across streams is open to the people the site's admin lets in. Sign in with your destiny.gg account to use it.</p>
<div class="row"><a class="btn" href="${base}/login?next=${encodeURIComponent("/dgg-dvr/")}">SIGN IN WITH DESTINY.GG</a></div>
${PRIVACY}`, remember(false));
  }
  const out = `<form method="post" action="${base}/logout"><button type="submit">SIGN OUT</button></form>`;
  const adminLink = v.admin ? `<a class="btn" href="${base}/admin">ADMIN</a>` : "";
  if (v.allowed) {
    return shell("DGG DVR · Signed in", `<h1>DGG DVR · SIGNED IN</h1>${err}
<p>Signed in as <b>${esc(v.username)}</b>. The overview's search box searches what was said on stream for you.</p>
<div class="row"><a class="btn" href="/dgg-dvr/">OPEN DGG DVR</a>${adminLink}${out}</div>${PRIVACY}`, remember(true));
  }
  return shell("DGG DVR · Signed in", `<h1>DGG DVR · SIGNED IN</h1>${err}
<p>Signed in as <b>${esc(v.username)}</b>, but this account isn't on the list for the transcript search. Ask the site's admin to add <b>${esc(v.username)}</b>.</p>
<div class="row"><a class="btn" href="/dgg-dvr/">OPEN DGG DVR</a>${out}</div>${PRIVACY}`, remember(false));
}

export function adminPage(base: string, v: Viewer): string {
  return shell("DGG DVR · Admin", `<h1>DGG DVR · WHO MAY SEARCH</h1>
<p class="muted">Signed in as ${esc(v.username)}. Add people by destiny.gg username; their first sign-in ties the entry to their account, so renaming keeps them in and someone taking the old name later doesn't get in. A removal counts at once.</p>
<form id="add" class="row"><input id="name" placeholder="destiny.gg username" aria-label="destiny.gg username" required autocomplete="off">
<input id="note" placeholder="note (optional)" aria-label="Note" autocomplete="off"><button type="submit">ADD</button><span id="msg" class="err" role="status"></span></form>
<h2>ON THE LIST</h2><div class="scroll"><table><thead><tr><th>Username</th><th>Account</th><th>Note</th><th>Added</th><th></th></tr></thead><tbody id="list"></tbody></table></div>
<h2>RECENT SIGN-INS</h2><div class="scroll"><table><thead><tr><th>Username</th><th>First</th><th>Last</th><th></th></tr></thead><tbody id="users"></tbody></table></div>
<h2>STREAM LIMIT</h2><p id="limit" class="muted"></p>
<div class="row"><a class="btn" href="${base}/">BACK</a></div>`, ADMIN_SCRIPT.replaceAll("__BASE__", JSON.stringify(base)));
}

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
  const admins = new Set(d.admins);
  $("list").replaceChildren(...d.list.map((w) => {
    const tr = document.createElement("tr");
    const account = !w.dggId ? "not signed in yet" : w.current && w.current.toLowerCase() !== w.username.toLowerCase() ? "now " + w.current : "signed in " + when(w.lastSeen);
    tr.append(cell(w.username), cell(account), cell(w.note), cell(when(w.addedAt) + " by " + w.addedBy));
    const td = document.createElement("td"), b = document.createElement("button");
    b.textContent = "REMOVE";
    b.onclick = async () => { if (!confirmRemove(b)) return; await call("/api/whitelist/remove", { id: w.id }); load(); };
    td.append(b); tr.append(td);
    return tr;
  }));
  if (!d.list.length) $("list").innerHTML = '<tr><td colspan="5" class="muted">Nobody yet. Admins can always search.</td></tr>';
  $("users").replaceChildren(...d.users.map((u) => {
    const tr = document.createElement("tr");
    tr.append(cell(u.username), cell(when(u.firstSeen)), cell(when(u.lastSeen)));
    const td = document.createElement("td");
    if (admins.has(u.username.toLowerCase())) td.textContent = "admin";
    else if (u.listed) td.textContent = "on the list";
    else { const b = document.createElement("button"); b.textContent = "ADD"; b.onclick = () => add(u.username, ""); td.append(b); }
    tr.append(td);
    return tr;
  }));
  $("limit").textContent = "Visitors not on the list may read " + d.limit.perHour + " streams' transcripts an hour (per IP). In the past day " + d.limit.refusedIps + " IPs were turned away " + d.limit.refused + " times.";
}
// Two clicks to remove: the first arms the button.
function confirmRemove(b) {
  if (b.dataset.armed) return true;
  b.dataset.armed = "1"; b.textContent = "SURE?";
  setTimeout(() => { delete b.dataset.armed; b.textContent = "REMOVE"; }, 3000);
  return false;
}
async function add(username, note) {
  $("msg").textContent = "";
  try { await call("/api/whitelist", { username, note }); $("name").value = ""; $("note").value = ""; load(); }
  catch (e) { $("msg").textContent = e.message; }
}
$("add").onsubmit = (e) => { e.preventDefault(); add($("name").value, $("note").value); };
load().catch((e) => { $("msg").textContent = "Couldn't load: " + e.message; });
`;
