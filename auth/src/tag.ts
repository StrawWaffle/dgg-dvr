// The tagging page, for the people who write the Last Week on Destiny sheet (role "editor") and
// admins: the live transcript of Destiny's own streams, where a click on a line makes a row (time,
// subject, topic) to paste into the sheet. Rows stay in the browser; nothing here writes to the sheet.
//   GET /tag               the page (tag-lib.js and tag-client.js, inlined)
//   GET /api/tag/streams   Destiny's streams with a transcript, newest first
//   GET /api/tag/lines     one stream's lines by cursor: stream=, since= (as /api/live/lines)
// Only the channel "destiny" is answered: the other channels' transcripts are for admins (live.ts).
// Where the stream is in the sheet comes from the home server's public /now.json (scripts/live_addon.py).
import type { Context, Hono } from "hono";
import { readFileSync } from "node:fs";
import type { Viewer } from "./auth.ts";
import type { Db } from "./db.ts";
import type { Env } from "./env.ts";
import { WORKER_GONE_MS, linesSince, workerSeen } from "./live.ts";
import { esc, shell } from "./pages.ts";

const CHANNEL = "destiny";
const MAX_LINES = 2000; // about seven hours of a stream

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const SCRIPT = `${read("./tag-lib.js")}\n${read("./tag-client.js")}`;

export interface TagDeps { db: Db; env: Env; now: () => number; viewer: (c: Context) => Viewer | null }

export function tagRoutes(app: Hono, { db, env, now, viewer }: TagDeps) {
  const editor = (c: Context) => { const v = viewer(c); return v?.editor ? v : null; };

  app.get("/tag", (c) => {
    const v = viewer(c);
    if (!v) return c.redirect(`${env.base}/login?next=${encodeURIComponent(`${env.base}/tag`)}`, 302);
    if (!v.editor) return c.redirect(`${env.base}/`, 302);
    return c.html(tagPage(env.base, v));
  });

  app.get("/api/tag/streams", (c) => {
    if (!editor(c)) return c.json({ error: "LWOD editors only" }, 403);
    const t = now(), seen = workerSeen(db), up = !!seen && t - seen < WORKER_GONE_MS;
    const rows = db.prepare(`SELECT s.id, s.title, s.start, s.live, s.updated_at AS updatedAt FROM live_streams s
        WHERE s.channel = ? AND EXISTS (SELECT 1 FROM live_lines l WHERE l.stream = s.id)
        ORDER BY s.start DESC LIMIT 60`).all(CHANNEL) as { id: string; title: string; start: number | null; live: number; updatedAt: number }[];
    return c.json({
      streams: rows.map(({ updatedAt, ...r }) => ({ ...r, live: !!r.live && up && t - updatedAt < WORKER_GONE_MS })),
      worker: { lastSeen: seen, up },
    });
  });

  app.get("/api/tag/lines", (c) => {
    if (!editor(c)) return c.json({ error: "LWOD editors only" }, 403);
    const id = c.req.query("stream") ?? "";
    if (!db.prepare("SELECT 1 FROM live_streams WHERE id = ? AND channel = ?").get(id, CHANNEL)) return c.json({ error: "no such stream" }, 404);
    return c.json(linesSince(db, id, Math.max(Number(c.req.query("since")) || 0, 0), MAX_LINES));
  });
}

function tagPage(base: string, v: Viewer): string {
  return shell("DGG DVR · Tagging", `<header><h1>DGG DVR · TAGGING</h1>
<select id="stream" aria-label="Stream"></select>
<label id="clockbox" hidden>Times for <select id="clock"><option value="live">the live YouTube video</option><option value="kick">the re-upload and Kick</option></select></label>
<a href="${base}/">${esc(v.username)}</a></header>
<div id="sheet" role="status" hidden></div>
<div class="cols">
<section aria-label="Transcript"><p id="status" class="muted" role="status">Loading…</p>
<div id="lines" tabindex="0"></div>
<button id="now" type="button" hidden>BACK TO NOW</button></section>
<section aria-label="Rows"><h2>ROWS FOR THE SHEET</h2>
<p id="empty" class="muted">Click a line of the transcript to add a row at its time. Rows are saved in this browser only.</p>
<div id="rows"></div>
<div id="copy" hidden>
<div class="step"><button id="copy-times" type="button"></button><span id="to-times" class="muted"></span></div>
<div class="step"><button id="copy-topics" type="button"></button><span id="to-topics" class="muted"></span></div>
<div class="step"><button id="done" type="button">UNTICK THEM</button><span class="muted">once they're in the sheet</span></div>
<p id="copied" class="muted" role="status"></p></div>
</section></div>
<datalist id="subjects"></datalist>`, `const base = ${JSON.stringify(base)};\n${SCRIPT}`, STYLE, true);
}

const STYLE = `
main { max-width: 1500px; padding: 16px; }
header { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-bottom: 12px; }
header h1 { margin: 0; }
header > a { margin-left: auto; }
#stream { max-width: 100%; flex: 0 1 440px; }
#sheet { border: 1px solid var(--line); padding: 8px 12px; margin-bottom: 12px; }
#sheet.warn { border-color: var(--warn); }
#sheet p { margin: 0; }
#sheet.warn p:first-child { color: var(--warn); }
#sheet button { padding: 5px 8px; margin: 6px 8px 0 0; }
.cols { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 24px; }
.cols h2 { margin: 0 0 8px; }
.cols section > p { margin: 0 0 8px; }
#lines { position: relative; height: calc(100vh - 210px); min-height: 320px; overflow-y: auto; border: 1px solid var(--line); background: var(--raised); }
#lines > button { display: grid; grid-template-columns: 8ch 1fr; gap: 12px; width: 100%; padding: 3px 12px; background: none; border: 0; border-radius: 0;
  text-align: left; font: inherit; letter-spacing: 0; content-visibility: auto; contain-intrinsic-size: auto 29px; }
#lines > button:hover { background: var(--line); }
#lines > button.on { background: var(--line); box-shadow: inset 3px 0 var(--vfd); }
#lines time { color: var(--muted); font: 13px/1.7 ui-monospace, monospace; }
#lines .chap { padding: 4px 12px; color: var(--vfd); border-top: 1px solid var(--line); overflow-wrap: anywhere; }
#lines .chap time { color: inherit; margin-right: 12px; }
#now { margin-top: 8px; }
.tag { border-bottom: 1px solid var(--line); padding: 8px 0; }
.tag .f { display: grid; grid-template-columns: auto 84px 15ch 1fr auto; gap: 6px; align-items: center; }
.tag input { width: 100%; min-width: 0; }
.tag input[type=checkbox] { width: 16px; height: 16px; accent-color: var(--vfd); }
.tag .time { font: 13px/1.5 ui-monospace, monospace; }
.tag .bad { border-color: var(--warn); }
.tag .f button { padding: 8px 9px; }
.tag.off .f > :not(:first-child) { opacity: .55; }
.fine { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin-top: 6px; }
.fine button { padding: 4px 5px; font: 13px/1.2 system-ui, sans-serif; letter-spacing: 0; }
.fine button[aria-pressed=true] { border-color: var(--vfd); color: var(--vfd); }
.fine a { margin-left: auto; font-size: 13px; }
.step { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; margin-top: 10px; }
#copied { margin-top: 10px; }
button:focus-visible, select:focus-visible, a:focus-visible, #lines:focus-visible { outline: 2px solid var(--vfd); outline-offset: -2px; }
@media (max-width: 900px) {
  .cols { grid-template-columns: minmax(0, 1fr); }
  #lines { height: 48vh; min-height: 240px; }
  .tag .f { grid-template-columns: auto 84px 1fr auto; }
  .tag .topic { grid-column: 1 / -1; grid-row: 2; }
}
`;
