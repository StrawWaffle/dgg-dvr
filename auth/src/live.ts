// Live transcripts, for admins only: what's said on the streams the home server's worker follows
// (scripts/live_captions.py: Destiny and chat's top Kick embeds, from Kick's own live captions).
//   POST /api/live/ingest          the worker, with LIVE_INGEST_TOKEN: streams and their lines
//   GET  /api/live/streams         streams followed, live ones first
//   GET  /api/live/lines           lines by cursor (since=<id>), or a stream's last lines (stream=&tail=)
//   GET  /api/live/text            one stream's transcript as plain text
//   GET  /live                     the page that shows them as they come
//   GET/POST /api/tokens[/remove]  personal tokens for the API above (Authorization: Bearer <token>)
// A line is one caption piece (~12.5 s on Kick). A piece sent again replaces its line under a new
// id (Whisper's, a few minutes later, takes the place of Kick's caption), so a reader following `since` gets the corrected line and should replace it by (stream, piece).
// Its `w` has each word's own time, tenths of a second from t (null on lines from before 25 Dec 2026).
import type { Context, Hono } from "hono";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { sha256hex, type Viewer } from "./auth.ts";
import type { Db } from "./db.ts";
import { isAdmin, type Env } from "./env.ts";
import { livePage } from "./pages.ts";

export interface LiveDeps {
  db: Db;
  env: Env;
  now: () => number;
  viewer: (c: Context) => Viewer | null;
  sameOrigin: (c: Context) => boolean;
}

/** The worker counts as gone after this long without a word; its streams then show as not live. */
export const WORKER_GONE_MS = 5 * 60_000;
const MAX_STREAMS = 50, MAX_LINES = 2000, MAX_TEXT = 4000;

export interface IngestStream { id: string; platform: string; channel: string; title: string; start: number | null;
  source: string; rank: number | null; live: boolean }
export interface IngestLine { stream: string; piece: number; t: number; text: string; w: number[] | null; via: string }

const str = (v: unknown, max: number, re?: RegExp): string | null =>
  typeof v === "string" && v.length <= max && (!re || re.test(v)) ? v : null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The worker's body, checked: { streams: [...], lines: [...] }, or what's wrong with it. */
export function parseIngest(body: unknown): { streams: IngestStream[]; lines: IngestLine[] } | string {
  if (!body || typeof body !== "object") return "not JSON";
  const b = body as { streams?: unknown; lines?: unknown };
  const rawStreams = b.streams ?? [], rawLines = b.lines ?? [];
  if (!Array.isArray(rawStreams) || rawStreams.length > MAX_STREAMS) return "streams";
  if (!Array.isArray(rawLines) || rawLines.length > MAX_LINES) return "lines";
  const streams: IngestStream[] = [];
  for (const s of rawStreams as Record<string, unknown>[]) {
    const id = str(s?.id, 100, /^[a-z]{2,20}-[A-Za-z0-9_-]{1,80}$/);
    const platform = str(s?.platform, 20, /^[a-z]+$/);
    const channel = str(s?.channel, 64, /^[A-Za-z0-9_.-]+$/);
    if (!id || !platform || !channel || !id.startsWith(`${platform}-`)) return "stream id, platform or channel";
    const start = s.start == null ? null : num(s.start);
    const rank = s.rank == null ? null : num(s.rank);
    if ((s.start != null && start == null) || (s.rank != null && rank == null)) return "stream start or rank";
    streams.push({ id, platform, channel, title: (str(s.title, 300) ?? "").trim(), start, rank,
      source: str(s.source, 20, /^[a-z]*$/) ?? "", live: s.live !== false });
  }
  const lines: IngestLine[] = [];
  for (const l of rawLines as Record<string, unknown>[]) {
    const stream = str(l?.stream, 100), piece = num(l?.piece), t = num(l?.t), text = str(l?.text, MAX_TEXT);
    if (!stream || piece == null || !Number.isInteger(piece) || piece < 0 || t == null || t < 0 || text == null) return "line";
    const w = l.w == null ? null : l.w;
    if (w && !(Array.isArray(w) && w.every((x) => Number.isInteger(x) && x >= 0 && x < 100_000)
      && w.length === (text ? text.split(" ").length : 0))) return "line's word times";
    lines.push({ stream, piece, t, text, w: w as number[] | null, via: l.via === "whisper" ? "whisper" : "" });
  }
  return { streams, lines };
}

export function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const bearer = (c: Context) => /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? null;

interface LineRow { id: number; stream: string; piece: number; t: number; text: string; w: string | null; at: number | null }
const LINE_COLS = `l.id, l.stream, l.piece, l.t, l.text, l.w, CASE WHEN s.start IS NULL THEN NULL ELSE s.start + l.t END AS at
                   FROM live_lines l JOIN live_streams s ON s.id = l.stream`;
const withTimes = (r: LineRow) => ({ ...r, w: r.w ? r.w.split(",").map(Number) : null });

/** Lines sent after the cursor `since`, one stream's or every stream's, and where to carry on. */
export function linesSince(db: Db, stream: string | null, since: number, limit: number) {
  const top = (db.prepare("SELECT coalesce(max(id), 0) AS m FROM live_lines").get() as { m: number }).m;
  const rows = (stream
    ? db.prepare(`SELECT ${LINE_COLS} WHERE l.id > ? AND l.id <= ? AND l.stream = ? ORDER BY l.id LIMIT ?`).all(since, top, stream, limit)
    : db.prepare(`SELECT ${LINE_COLS} WHERE l.id > ? AND l.id <= ? ORDER BY l.id LIMIT ?`).all(since, top, limit)) as unknown as LineRow[];
  // A full page: more may follow, carry on from its last line. Otherwise everything up to `top` is in.
  const more = rows.length === limit;
  return { lines: rows.map(withTimes), next: more ? rows[rows.length - 1]!.id : top, more };
}

/** When the home server's worker was last heard from. */
export function workerSeen(db: Db): number | null {
  return Number((db.prepare("SELECT v FROM kv WHERE k = 'worker_seen'").get() as { v: string } | undefined)?.v ?? 0) || null;
}

export function newToken(): string {
  return `dvr_${randomBytes(32).toString("base64url")}`;
}

export function liveRoutes(app: Hono, { db, env, now, viewer, sameOrigin }: LiveDeps) {
  /** An admin, by session or by one of their tokens: their username, or null. */
  const owner = (c: Context): string | null => {
    const token = bearer(c);
    if (token) {
      const row = db.prepare(`SELECT t.id, t.owner, t.owner_id AS ownerId, u.username FROM api_tokens t
                              LEFT JOIN users u ON u.dgg_id = t.owner_id WHERE t.token_hash = ?`).get(sha256hex(token)) as
        { id: number; owner: string; ownerId: string | null; username: string | null } | undefined;
      // Its maker's account, as it is now; a token with no account behind it doesn't work.
      if (!row?.ownerId || !row.username || !isAdmin(env, row.ownerId, row.username)) return null;
      db.prepare("UPDATE api_tokens SET last_used = ? WHERE id = ?").run(now(), row.id);
      return row.username;
    }
    const v = viewer(c);
    return v?.admin ? v.username : null;
  };
  const sessionAdmin = (c: Context) => { const v = viewer(c); return v?.admin ? v : null; };

  app.post("/api/live/ingest", async (c) => {
    if (!env.ingestToken) return c.json({ error: "live transcripts are off" }, 404);
    const token = bearer(c);
    if (!token || !same(token, env.ingestToken)) return c.json({ error: "token" }, 401);
    const parsed = parseIngest(await c.req.json().catch(() => null));
    if (typeof parsed === "string") return c.json({ error: `bad ${parsed}` }, 400);
    const t = now();
    const known = new Set(parsed.streams.map((s) => s.id));
    for (const l of parsed.lines) {
      if (!known.has(l.stream) && !db.prepare("SELECT 1 FROM live_streams WHERE id = ?").get(l.stream)) {
        return c.json({ error: `unknown stream ${l.stream}` }, 400);
      }
    }
    const upsert = db.prepare(`INSERT INTO live_streams (id, platform, channel, title, start, source, rank, live, first_seen, updated_at, ended_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, start = coalesce(excluded.start, start), source = excluded.source,
        rank = excluded.rank, live = excluded.live, updated_at = excluded.updated_at,
        ended_at = CASE WHEN excluded.live = 1 THEN NULL ELSE coalesce(ended_at, excluded.ended_at) END`);
    const drop = db.prepare("DELETE FROM live_lines WHERE stream = ? AND piece = ?");
    const whispered = db.prepare("SELECT 1 FROM live_lines WHERE stream = ? AND piece = ? AND via = 'whisper'");
    const add = db.prepare("INSERT INTO live_lines (stream, piece, t, text, w, via, received) VALUES (?, ?, ?, ?, ?, ?, ?)");
    db.exec("BEGIN");
    try {
      for (const s of parsed.streams) {
        upsert.run(s.id, s.platform, s.channel, s.title, s.start, s.source, s.rank, s.live ? 1 : 0, t, t, s.live ? null : t);
      }
      for (const l of parsed.lines) {
        if (!l.via && whispered.get(l.stream, l.piece)) continue; // Kick's caption doesn't replace Whisper's
        drop.run(l.stream, l.piece);
        add.run(l.stream, l.piece, l.t, l.text, l.w?.length ? l.w.join(",") : null, l.via, t);
      }
      // The caption worker always says what it follows; lines alone (Whisper's) don't mean it's there.
      if (parsed.streams.length) db.prepare("INSERT INTO kv (k, v) VALUES ('worker_seen', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(t));
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return c.json({ ok: true, streams: parsed.streams.length, lines: parsed.lines.length });
  });

  app.get("/api/live/streams", (c) => {
    if (!owner(c)) return c.json({ error: "admins only" }, 403);
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 500);
    const seen = workerSeen(db), t = now();
    const workerUp = !!seen && t - seen < WORKER_GONE_MS;
    const rows = db.prepare(`SELECT s.id, s.platform, s.channel, s.title, s.start, s.source, s.rank, s.live,
        s.first_seen AS firstSeen, s.updated_at AS updatedAt, s.ended_at AS endedAt,
        (SELECT count(*) FROM live_lines l WHERE l.stream = s.id) AS lines,
        (SELECT max(l.t) FROM live_lines l WHERE l.stream = s.id) AS lastT
      FROM live_streams s ORDER BY s.live DESC, s.source = 'destiny' DESC, CASE WHEN s.live = 1 THEN coalesce(s.rank, 99) ELSE 0 END, s.updated_at DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
    const streams = rows.map((r) => ({ ...r, live: !!r.live && workerUp && t - Number(r.updatedAt) < WORKER_GONE_MS }));
    streams.sort((a, b) => Number(b.live) - Number(a.live)); // stable: keeps the order above among each
    return c.json({ streams, worker: { lastSeen: seen, up: workerUp } });
  });

  app.get("/api/live/lines", (c) => {
    if (!owner(c)) return c.json({ error: "admins only" }, 403);
    const stream = c.req.query("stream") || null;
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 500, 1), MAX_LINES);
    const tail = Number(c.req.query("tail")) || 0;
    const top = (db.prepare("SELECT coalesce(max(id), 0) AS m FROM live_lines").get() as { m: number }).m;
    if (stream && tail > 0) {
      const rows = db.prepare(`SELECT ${LINE_COLS} WHERE l.stream = ? AND l.id <= ? ORDER BY l.piece DESC LIMIT ?`)
        .all(stream, top, Math.min(tail, MAX_LINES)) as unknown as LineRow[];
      return c.json({ lines: rows.reverse().map(withTimes), next: top });
    }
    return c.json(linesSince(db, stream, Math.max(Number(c.req.query("since")) || 0, 0), limit));
  });

  app.get("/api/live/text", (c) => {
    if (!owner(c)) return c.text("admins only", 403);
    const id = c.req.query("stream") ?? "";
    const s = db.prepare("SELECT channel, title, start FROM live_streams WHERE id = ?").get(id) as
      { channel: string; title: string; start: number | null } | undefined;
    if (!s) return c.text("no such stream", 404);
    const lines = db.prepare("SELECT t, text FROM live_lines WHERE stream = ? ORDER BY piece").all(id) as { t: number; text: string }[];
    const clock = (t: number) => { const x = Math.floor(t); return `${Math.floor(x / 3600)}:${String(Math.floor(x / 60) % 60).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
    const head = `# ${s.channel}: ${s.title}${s.start ? ` (started ${new Date(s.start * 1000).toISOString()})` : ""}\n`;
    return c.text(head + lines.map((l) => `[${clock(l.t)}] ${l.text}`).join("\n") + "\n");
  });

  app.get("/live", (c) => {
    const v = viewer(c);
    if (!v) return c.redirect(`${env.base}/login?next=${encodeURIComponent(`${env.base}/live`)}`, 302);
    if (!v.admin) return c.redirect(`${env.base}/`, 302); // signed in, not an admin: no loop through destiny.gg
    return c.html(livePage(env.base, v));
  });

  // ---------- tokens: made and revoked from the admin page only, never with a token ----------
  app.get("/api/tokens", (c) => {
    if (!sessionAdmin(c)) return c.json({ error: "admins only" }, 403);
    return c.json({ tokens: db.prepare(`SELECT id, name, owner, created_at AS createdAt, last_used AS lastUsed
                                       FROM api_tokens ORDER BY created_at DESC`).all() });
  });

  app.post("/api/tokens", async (c) => {
    const v = sessionAdmin(c);
    if (!v) return c.json({ error: "admins only" }, 403);
    if (!sameOrigin(c)) return c.json({ error: "bad origin" }, 403);
    const body = (await c.req.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 60) : "";
    if (!name) return c.json({ error: "Give the token a name." }, 400);
    const token = newToken();
    db.prepare("INSERT INTO api_tokens (name, token_hash, owner, owner_id, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(name, sha256hex(token), v.username.toLowerCase(), v.dggId, now());
    return c.json({ ok: true, token });
  });

  app.post("/api/tokens/remove", async (c) => {
    if (!sessionAdmin(c)) return c.json({ error: "admins only" }, 403);
    if (!sameOrigin(c)) return c.json({ error: "bad origin" }, 403);
    const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null;
    if (typeof body?.id !== "number") return c.json({ error: "which one?" }, 400);
    db.prepare("DELETE FROM api_tokens WHERE id = ?").run(body.id);
    return c.json({ ok: true });
  });
}
