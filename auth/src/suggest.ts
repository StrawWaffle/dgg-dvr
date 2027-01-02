// Rows suggested for the LWOD sheet: made on the home server from the stream itself, shown on the tagging
// page to the LWOD editors and admins, to add, change or leave out. Nothing here writes to the sheet.
//   POST /api/live/suggest      the home server, with LIVE_INGEST_TOKEN: a stream's whole set, replacing the last
//   GET  /api/tag/suggestions   stream=: { rows, upto, updated }, no rows when there are none
// A row keeps its id while later rounds move it a little or learn more about it; `t` is seconds into Kick's recording.
import type { Context, Hono } from "hono";
import type { TagDeps } from "./tag.ts";
import { bearer, same } from "./live.ts";

export interface Suggestion { id: string; t: number; subject: string; topic: string; sure: boolean; why: string[]; options: string[]; voice: number | null }

const MAX_ROWS = 500;
const text = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const texts = (v: unknown, n: number, max: number): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? v.slice(0, n).map((x: string) => x.slice(0, max)) : null;
const seconds = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** The home server's body, checked, or what's wrong with it. */
export function parseSuggest(body: unknown): { stream: string; upto: number; rows: Suggestion[] } | string {
  const b = body as { stream?: unknown; upto?: unknown; rows?: unknown } | null;
  if (!b || typeof b !== "object") return "not JSON";
  const upto = seconds(b.upto);
  if (typeof b.stream !== "string" || upto === null) return "stream or upto";
  if (!Array.isArray(b.rows) || b.rows.length > MAX_ROWS) return "rows";
  const rows: Suggestion[] = [];
  for (const r of b.rows as Record<string, unknown>[]) {
    const t = seconds(r?.t), subject = text(r?.subject, 60), topic = text(r?.topic, 300), why = texts(r?.why, 12, 400), options = texts(r?.options, 10, 300);
    if (typeof r?.id !== "string" || !/^[\w-]{1,40}$/.test(r.id) || t === null || !subject || topic === null || !why || !options) return "row";
    rows.push({ id: r.id, t, subject, topic, sure: r.sure === true, why, options, voice: Number.isInteger(r.voice) ? r.voice as number : null });
  }
  return { stream: b.stream, upto, rows };
}

export function suggestRoutes(app: Hono, { db, env, now, viewer }: TagDeps) {
  app.post("/api/live/suggest", async (c: Context) => {
    if (!env.ingestToken) return c.json({ error: "suggestions are off" }, 404);
    const token = bearer(c);
    if (!token || !same(token, env.ingestToken)) return c.json({ error: "token" }, 401);
    const got = parseSuggest(await c.req.json().catch(() => null));
    if (typeof got === "string") return c.json({ error: `bad ${got}` }, 400);
    // Only his own streams have a sheet, and only they are answered below.
    if (!db.prepare("SELECT 1 FROM live_streams WHERE id = ? AND channel = 'destiny'").get(got.stream)) return c.json({ error: "no such stream" }, 404);
    db.prepare(`INSERT INTO live_suggest (stream, upto, rows, updated) VALUES (?, ?, ?, ?)
      ON CONFLICT(stream) DO UPDATE SET upto = excluded.upto, rows = excluded.rows, updated = excluded.updated`).run(got.stream, got.upto, JSON.stringify(got.rows), now());
    return c.json({ ok: true, rows: got.rows.length });
  });

  app.get("/api/tag/suggestions", (c) => {
    if (!viewer(c)?.editor) return c.json({ error: "LWOD editors only" }, 403);
    const r = db.prepare(`SELECT g.upto, g.rows, g.updated FROM live_suggest g JOIN live_streams s ON s.id = g.stream
      WHERE g.stream = ? AND s.channel = 'destiny'`).get(c.req.query("stream") ?? "") as { upto: number; rows: string; updated: number } | undefined;
    return c.json(r ? { rows: JSON.parse(r.rows) as Suggestion[], upto: r.upto, updated: r.updated } : { rows: [], upto: null, updated: null });
  });
}
