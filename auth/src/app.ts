// The routes, all under env.base (/dgg-dvr/auth), behind the VPS's Caddy:
//   GET  /            the sign-in page (not linked from the site)
//   GET  /login       to destiny.gg;  GET /callback  back from it
//   POST /logout
//   GET  /me          { user, said, admin } for the overview, which shows the transcript search on said
//   GET  /check       Caddy's forward_auth for /dgg-dvr/data/said/*: Destiny's search index (index.json,
//                     i/) for those with search access, every stream's (all/) for admins only; a
//                     stream's lines (t/<id>/…) for anyone, 20 streams an hour per IP
//   GET  /admin       the search-access page ("whitelist" in the code), for admins (ADMIN_DGG_USER_IDS);
//                     /api/admin, /api/whitelist[/remove]
//                     An entry's role is search access, or LWOD editor: that plus the tagging page
//   GET  /tag         the tagging page and its API, for LWOD editors and admins: tag.ts
//   GET  /room        watching together, a WebSocket: rooms.ts, rooms-ws.ts;  GET /room/<id>: what it's showing
//   GET  /api/kick-video/<channel>/<id>  a Kick VOD's playlist, for a pasted kick.com link: one looked
//                     up before for anyone, another for signed-in people, KICK_PER_HOUR each (the home server
//                     asks Kick);  GET /api/kick-recording/<id>  one looked up before, by its recording's id
//   /api/rooms[/ban, /unban]  who's in the rooms, and who's kept from hosting or out of them, for admins (bans.ts)
//   live transcripts and API tokens, admins only: live.ts
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_COOKIE, SESSION_TTL_MS, STATE_COOKIE, STATE_TTL_S, SignInError, endSession, finishSignIn, startSignIn, viewerFor, type Viewer } from "./auth.ts";
import { Bans } from "./bans.ts";
import type { Db } from "./db.ts";
import { isAdmin, signInOn, type Env } from "./env.ts";
import { StreamLimit } from "./limit.ts";
import { liveRoutes } from "./live.ts";
import { adminPage, signInPage, signedInPage } from "./pages.ts";
import type { Rooms } from "./rooms.ts";
import { tagRoutes } from "./tag.ts";

export interface Deps { db: Db; env: Env; http?: typeof fetch; now?: () => number; limit?: StreamLimit; rooms?: Rooms; bans?: Bans }

/** What a request under /dgg-dvr/data/said/ asks for: the Destiny-only search index, every stream's
 * (all/, admins only), or one stream's lines. */
export function saidFile(uri: string | undefined): { kind: "index" } | { kind: "all" } | { kind: "stream"; id: string } | null {
  if (!uri) return null;
  let path: string;
  try { path = decodeURIComponent(new URL(uri, "http://x").pathname); } catch { return null; }
  const m = /^\/dgg-dvr\/data\/said\/(.+)$/.exec(path);
  if (!m || m[1]!.includes("..")) return null;
  const t = /^t\/([^/]+)\/\d+\.txt$/.exec(m[1]!);
  if (t) return { kind: "stream", id: t[1]! };
  if (m[1]!.startsWith("all/")) return { kind: "all" };
  // streams.json (which streams have a transcript, no words) is public and never asks here;
  // everything else, index.json and the shards, is the search.
  return { kind: "index" };
}

/** The visitor's IP: Cloudflare's header (the site is only reachable through its tunnel). */
export function ipOf(c: Context): string {
  return c.req.header("cf-connecting-ip")?.trim() || c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export function createApp({ db, env, http = fetch, now = Date.now, limit = new StreamLimit(env.streamsPerHour), rooms, bans }: Deps) {
  const keep = bans ?? new Bans(db, now);
  const app = new Hono({ strict: false }).basePath(env.base); // /dgg-dvr/auth/ and /dgg-dvr/auth alike
  const viewer = (c: Context): Viewer | null => viewerFor(db, env, getCookie(c, SESSION_COOKIE), now());
  const noStore = (c: Context) => { c.header("Cache-Control", "no-store"); c.header("X-Robots-Tag", "noindex"); };

  app.use("*", async (c, next) => { await next(); if (!c.res.headers.has("Cache-Control")) noStore(c); });

  app.get("/", (c) => {
    noStore(c);
    return c.html(signInPage(env.base, viewer(c), c.req.query("error") ?? ""));
  });

  // The state cookie: only sent back to the callback, and Lax so destiny.gg's redirect (a top-level GET) carries it.
  const stateCookie = { path: `${env.base}/callback`, httpOnly: true, secure: env.secureCookie, sameSite: "Lax" } as const;

  app.get("/login", (c) => {
    if (!signInOn(env)) return c.redirect(`${env.base}/?error=${encodeURIComponent("Signing in isn't set up yet.")}`, 302);
    const { url, state } = startSignIn(db, env, c.req.query("next") ?? "", now());
    setCookie(c, STATE_COOKIE, state, { ...stateCookie, maxAge: STATE_TTL_S });
    return c.redirect(url, 302);
  });

  app.get("/callback", async (c) => {
    const code = c.req.query("code"), state = c.req.query("state");
    const browserState = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, stateCookie);
    if (!code || !state) return c.redirect(`${env.base}/?error=${encodeURIComponent("destiny.gg didn't finish the sign-in.")}`, 302);
    try {
      const r = await finishSignIn(db, env, code, state, browserState, http, now());
      setCookie(c, SESSION_COOKIE, r.sessionToken, {
        path: "/dgg-dvr", httpOnly: true, secure: env.secureCookie, sameSite: "Lax", maxAge: SESSION_TTL_MS / 1000,
      });
      const v = viewerFor(db, env, r.sessionToken, now());
      noStore(c);
      return c.html(signedInPage(r.next || `${env.base}/`, !!v?.allowed, !!v?.admin));
    } catch (e) {
      const msg = e instanceof SignInError ? e.message : "The sign-in failed. Try again.";
      if (!(e instanceof SignInError)) console.error("sign-in", e);
      return c.redirect(`${env.base}/?error=${encodeURIComponent(msg)}`, 302);
    }
  });

  app.post("/logout", (c) => {
    if (!sameOrigin(c)) return c.text("Forbidden", 403);
    endSession(db, getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: "/dgg-dvr", secure: env.secureCookie });
    return c.redirect(`${env.base}/`, 303);
  });

  app.get("/me", (c) => {
    const v = viewer(c);
    return c.json({ user: v?.username ?? null, said: !!v?.allowed, tag: !!v?.editor, admin: !!v?.admin });
  });

  app.get("/check", (c) => {
    const f = saidFile(c.req.header("x-forwarded-uri"));
    if (!f) return c.text("Not found", 404);
    const v = viewer(c);
    if (f.kind === "all") return v?.admin ? c.body(null, 200) : c.text("Every stream's search is for admins only.", 403);
    if (v?.allowed) return c.body(null, 200);
    if (f.kind === "index") return c.text("The transcript search is for signed-in people only.", 403);
    if (limit.take(ipOf(c), f.id, now())) return c.body(null, 200);
    c.header("Retry-After", "3600");
    return c.text(`Transcripts of ${env.streamsPerHour} streams an hour at most. Try again later.`, 429);
  });

  // ---------- admin ----------
  const admin = (c: Context) => { const v = viewer(c); return v?.admin ? v : null; };

  app.get("/admin", (c) => {
    const v = admin(c);
    if (!v) return c.redirect(`${env.base}/`, 302);
    return c.html(adminPage(env.base, v));
  });

  app.get("/api/admin", (c) => {
    if (!admin(c)) return c.json({ error: "admins only" }, 403);
    const t = now();
    const list = db.prepare(`SELECT w.id, w.username, w.dgg_id AS dggId, u.username AS current, u.last_seen AS lastSeen,
                                    w.note, w.role, w.added_by AS addedBy, w.added_at AS addedAt
                             FROM whitelist w LEFT JOIN users u ON u.dgg_id = w.dgg_id ORDER BY w.username_lower`).all();
    const users = (db.prepare(`SELECT u.dgg_id AS dggId, u.username, u.first_seen AS firstSeen, u.last_seen AS lastSeen,
                                     (SELECT w.role FROM whitelist w WHERE w.dgg_id = u.dgg_id) AS role
                              FROM users u ORDER BY u.last_seen DESC LIMIT 100`).all() as { dggId: string; username: string }[])
      .map((u) => ({ ...u, admin: isAdmin(env, u.dggId, u.username) }));
    let refusedIps = 0, refused = 0;
    for (const r of limit.refused.values()) if (t - r.last < 86400_000) { refusedIps++; refused += r.count; }
    return c.json({ list, users, byIds: env.adminIds.size > 0, limit: { perHour: env.streamsPerHour, refusedIps, refused } });
  });

  app.post("/api/whitelist", async (c) => {
    const v = admin(c);
    if (!v) return c.json({ error: "admins only" }, 403);
    if (!sameOrigin(c)) return c.json({ error: "bad origin" }, 403);
    const body = (await c.req.json().catch(() => null)) as { username?: unknown; note?: unknown; role?: unknown } | null;
    const username = typeof body?.username === "string" ? body.username.trim().replace(/^@/, "") : "";
    const note = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : "";
    const role = body?.role ?? "search";
    if (!isRole(role)) return c.json({ error: "No such role." }, 400);
    if (!/^[A-Za-z0-9_]{1,40}$/.test(username)) return c.json({ error: "That isn't a destiny.gg username." }, 400);
    const lower = username.toLowerCase();
    if (db.prepare(`SELECT 1 FROM whitelist w LEFT JOIN users u ON u.dgg_id = w.dgg_id
                    WHERE (w.dgg_id IS NULL AND w.username_lower = ?) OR lower(u.username) = ?`).get(lower, lower)) {
      return c.json({ error: `${username} is already on the list.` }, 409);
    }
    // Someone who has signed in under this name is bound straight away.
    const known = db.prepare("SELECT dgg_id AS dggId FROM users WHERE lower(username) = ?").get(lower) as { dggId: string } | undefined;
    db.prepare("INSERT INTO whitelist (username, username_lower, dgg_id, note, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(username, lower, known?.dggId ?? null, note, role, v.username, now());
    return c.json({ ok: true });
  });

  app.post("/api/whitelist/role", async (c) => {
    if (!admin(c)) return c.json({ error: "admins only" }, 403);
    if (!sameOrigin(c)) return c.json({ error: "bad origin" }, 403);
    const body = (await c.req.json().catch(() => null)) as { id?: unknown; role?: unknown } | null;
    if (typeof body?.id !== "number" || !isRole(body.role)) return c.json({ error: "which one, and what role?" }, 400);
    db.prepare("UPDATE whitelist SET role = ? WHERE id = ?").run(body.role, body.id);
    return c.json({ ok: true });
  });

  app.post("/api/whitelist/remove", async (c) => {
    if (!admin(c)) return c.json({ error: "admins only" }, 403);
    if (!sameOrigin(c)) return c.json({ error: "bad origin" }, 403);
    const body = (await c.req.json().catch(() => null)) as { id?: unknown } | null;
    if (typeof body?.id !== "number") return c.json({ error: "which one?" }, 400);
    db.prepare("DELETE FROM whitelist WHERE id = ?").run(body.id);
    return c.json({ ok: true });
  });

  // ---------- a pasted Kick VOD ----------
  const kickLimit = new StreamLimit(env.kickPerHour);
  /** One looked up before, while Kick still has it. */
  const known = (by: "id" | "recording", value: string) => {
    db.prepare("DELETE FROM kick_videos WHERE exp <= ?").run(Math.floor(now() / 1000));
    return db.prepare(`SELECT src, start, title, channel, exp FROM kick_videos WHERE ${by} = ?`).get(value) as { src: string } | undefined;
  };
  app.get("/api/kick-recording/:id", (c) => {
    const k = known("recording", c.req.param("id"));
    return k ? c.json(k) : c.json({ error: "not known" }, 404);
  });
  app.get("/api/kick-video/:channel/:id", async (c) => {
    const v = viewer(c), { channel, id } = c.req.param();
    if (!/^[a-z0-9_-]{1,30}$/.test(channel) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$|^live$/.test(id)) return c.json({ error: "not a Kick VOD" }, 400);
    const live = id === "live", kept = live ? undefined : known("id", id); // live: what the channel streams now, never kept
    if (kept) return c.json(kept);
    if (!v) return c.json({ error: "sign in" }, 401);
    if (!env.ingestToken) return c.json({ error: "not set up" }, 503);
    if (!kickLimit.take(v.dggId, live ? `live ${channel}` : id, now())) return c.json({ error: `${env.kickPerHour} an hour` }, 429);
    const r = await http(`${env.kickLookup}/${channel}/${id}`, { headers: { authorization: `Bearer ${env.ingestToken}` }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (r?.status === 200) {
      const k = (await r.json()) as { src?: unknown; start?: unknown; title?: unknown; exp?: unknown };
      const rec = typeof k.src === "string" ? /^https:\/\/stream\.kick\.com\/[\w./-]+\/([\w-]{12})\/media\/[\w./-]+\.m3u8$/.exec(k.src) : null;
      if (!rec) return c.json({ error: "no answer" }, 502);
      const sec = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) ? x : null);
      if (live) return c.json({ src: rec[0], start: sec(k.start), title: typeof k.title === "string" ? k.title.slice(0, 200) : "", channel, exp: null });
      db.prepare("INSERT OR REPLACE INTO kick_videos (id, recording, channel, src, start, title, exp) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, rec[1]!, channel, rec[0], sec(k.start), typeof k.title === "string" ? k.title.slice(0, 200) : "", sec(k.exp) ?? Math.floor(now() / 1000) + 7 * 86400);
      return c.json(known("id", id)!);
    }
    return c.json({ error: r?.status === 404 ? "gone" : "no answer" }, r?.status === 404 ? 404 : r?.status === 429 ? 429 : 502);
  });

  // ---------- rooms ----------
  app.get("/room/:id", (c) => {
    const r = rooms?.peek(c.req.param("id"));
    return r ? c.json(r) : c.json({ error: "no such room" }, 404);
  });

  app.get("/api/rooms", (c) => {
    if (!admin(c)) return c.json({ error: "admins only" }, 403);
    return c.json({ rooms: rooms?.list() ?? [], ...keep.list() });
  });

  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  /** Bans: {username, level}, {room, person, what: "account" | "ip", level?}, or {ip, who}; note, and days for an IP. */
  app.post("/api/rooms/ban", async (c) => {
    const v = admin(c);
    if (!v) return c.json({ error: "admins only" }, 403);
    if (!sameOrigin(c)) return c.json({ error: "bad origin" }, 403);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const note = text(b.note, 200), level = b.level === "host" ? "host" : "join";
    const days = typeof b.days === "number" && b.days >= 1 && b.days <= 365 ? Math.round(b.days) : 30;
    const account = (dggId: string) => {
      const u = db.prepare("SELECT username FROM users WHERE dgg_id = ?").get(dggId) as { username: string } | undefined;
      if (isAdmin(env, dggId, u?.username ?? "")) return "That's an admin.";
      keep.banAccount(dggId, u?.username ?? dggId, level, note, v.username);
      return "";
    };
    let error = "";
    if (b.person !== undefined) {
      const p = rooms?.find(text(b.room, 40), text(b.person, 40));
      if (!p) return c.json({ error: "They're gone. Ban them by username or IP address instead." }, 404);
      if (b.what === "ip") { if (!keep.banIp(p.ip, p.name, days, note, v.username)) error = "No address to ban."; }
      else error = p.account ? account(p.account) : "They aren't signed in: ban their IP address.";
    } else if (b.ip !== undefined) {
      if (!keep.banIp(text(b.ip, 60), text(b.who, 60) || "typed in", days, note, v.username)) error = "That isn't an IP address.";
    } else {
      // By account, so a rename doesn't get around it.
      const name = text(b.username, 60).replace(/^@/, "");
      const u = db.prepare("SELECT dgg_id AS dggId FROM users WHERE lower(username) = ? ORDER BY last_seen DESC").get(name.toLowerCase()) as { dggId: string } | undefined;
      error = u ? account(u.dggId) : `Nobody called ${name || "that"} has signed in here.`;
    }
    if (error) return c.json({ error }, 400);
    rooms?.enforce();
    return c.json({ ok: true });
  });

  app.post("/api/rooms/unban", async (c) => {
    if (!admin(c)) return c.json({ error: "admins only" }, 403);
    if (!sameOrigin(c)) return c.json({ error: "bad origin" }, 403);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    keep.lift({ dggId: text(b.dggId, 40), hash: text(b.hash, 40) });
    return c.json({ ok: true });
  });

  liveRoutes(app, { db, env, now, viewer, sameOrigin });
  tagRoutes(app, { db, env, now, viewer });

  return app;
}

const isRole = (v: unknown): v is "search" | "editor" => v === "search" || v === "editor";

/** Changes come from this site's own pages: the browser's Origin, when sent, is the site's, and
 * fetches carry X-DVR (a header a form on another site can't add). */
function sameOrigin(c: Context): boolean {
  const origin = c.req.header("origin");
  const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
  if (origin && host && new URL(origin).host !== host) return false;
  return c.req.header("x-dvr") === "1" || c.req.header("content-type")?.startsWith("application/x-www-form-urlencoded") === true && !!origin;
}
