import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { readEnv } from "../src/env.ts";
import { parseIngest, WORKER_GONE_MS } from "../src/live.ts";

const ORIGIN = "https://strawwaffle.dev";
const INGEST = "i".repeat(40);

function setup() {
  const env = readEnv({
    DGG_CLIENT_ID: "id", DGG_CLIENT_SECRET: "secret", ADMIN_USERNAMES: "Boss", DB_PATH: ":memory:", LIVE_INGEST_TOKEN: INGEST,
  });
  const db = openDb(env.dbPath);
  let t = 1_000_000_000;
  const tokens = new Map<string, string>();
  const http = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (u.pathname === "/oauth/token") { const tok = `tok-${tokens.size}`; tokens.set(tok, u.searchParams.get("code")!); return Response.json({ access_token: tok }); }
    const [userId, username] = tokens.get(u.searchParams.get("token")!)!.split(":");
    return Response.json({ userId: Number(userId), username });
  }) as typeof fetch;
  const app = createApp({ db, env, http, now: () => t });
  const req = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", "strawwaffle.dev");
    if (init.cookie) headers.set("cookie", init.cookie);
    return app.request(`${ORIGIN}/dgg-dvr/auth${path}`, { ...init, headers });
  };
  const signIn = async (account: string) => {
    const r = await req("/login");
    const state = new URL(r.headers.get("location")!).searchParams.get("state")!;
    const cb = await req(`/callback?code=${encodeURIComponent(account)}&state=${state}`);
    return `dvr_session=${/dvr_session=([^;]+)/.exec(cb.headers.get("set-cookie") ?? "")![1]}`;
  };
  const ingest = (body: unknown, token = INGEST) => req("/api/live/ingest", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const post = (path: string, body: unknown, cookie: string) => req(path, {
    method: "POST", cookie, headers: { "content-type": "application/json", "x-dvr": "1", origin: ORIGIN }, body: JSON.stringify(body),
  });
  return { req, signIn, ingest, post, advance: (ms: number) => { t += ms; } };
}

const stream = (over: Record<string, unknown> = {}) =>
  ({ id: "kick-rec1", platform: "kick", channel: "destiny", title: "Stream", start: 1_000_000, source: "destiny", rank: 0, live: true, ...over });

test("the worker sends with its token only", async () => {
  const { ingest } = setup();
  assert.equal((await ingest({ streams: [stream()] }, "wrong".repeat(8))).status, 401);
  assert.equal((await ingest({ streams: [stream()] })).status, 200);
  assert.equal((await ingest({ lines: [{ stream: "kick-nope", piece: 0, t: 0, text: "x" }] })).status, 400);
  assert.equal((await ingest({ streams: [stream({ id: "twitch-rec1" })] })).status, 400); // id must match the platform
});

test("off without LIVE_INGEST_TOKEN", async () => {
  const env = readEnv({ DB_PATH: ":memory:" });
  const app = createApp({ db: openDb(env.dbPath), env });
  const r = await app.request(`${ORIGIN}/dgg-dvr/auth/api/live/ingest`, { method: "POST", headers: { authorization: "Bearer x" }, body: "{}" });
  assert.equal(r.status, 404);
  assert.throws(() => readEnv({ DB_PATH: ":memory:", LIVE_INGEST_TOKEN: "short" }));
});

test("admins read lines by cursor; a piece sent again replaces its line", async () => {
  const { ingest, req, signIn } = setup();
  const boss = await signIn("1:boss"), other = await signIn("2:other");
  await ingest({ streams: [stream()], lines: [{ stream: "kick-rec1", piece: 0, t: 1, text: "hello" }, { stream: "kick-rec1", piece: 1, t: 13, text: "there" }] });
  assert.equal((await req("/api/live/lines", { cookie: other })).status, 403);
  assert.equal((await req("/api/live/lines")).status, 403);
  const a = await (await req("/api/live/lines?since=0", { cookie: boss })).json() as { lines: { piece: number; text: string; at: number }[]; next: number };
  assert.deepEqual(a.lines.map((l) => l.text), ["hello", "there"]);
  assert.equal(a.lines[0]!.at, 1_000_001);
  // Nothing new: same cursor, nothing.
  const b = await (await req(`/api/live/lines?since=${a.next}`, { cookie: boss })).json() as { lines: unknown[]; next: number };
  assert.deepEqual(b.lines, []);
  assert.equal(b.next, a.next);
  // Piece 0 again, corrected: comes after the cursor; the stream keeps one line per piece.
  await ingest({ streams: [stream()], lines: [{ stream: "kick-rec1", piece: 0, t: 1, text: "hello world" }] });
  const c = await (await req(`/api/live/lines?since=${a.next}`, { cookie: boss })).json() as { lines: { text: string }[] };
  assert.deepEqual(c.lines.map((l) => l.text), ["hello world"]);
  const text = await (await req("/api/live/text?stream=kick-rec1", { cookie: boss })).text();
  assert.match(text, /\[0:00:01\] hello world\n\[0:00:13\] there\n$/);
  const tail = await (await req("/api/live/lines?stream=kick-rec1&tail=1", { cookie: boss })).json() as { lines: { text: string }[] };
  assert.deepEqual(tail.lines.map((l) => l.text), ["there"]);
});

test("a page of lines at a time", async () => {
  const { ingest, req, signIn } = setup();
  const boss = await signIn("1:boss");
  await ingest({ streams: [stream()], lines: [0, 1, 2, 3, 4].map((p) => ({ stream: "kick-rec1", piece: p, t: p * 12.5, text: `p${p}` })) });
  let since = 0; const got: string[] = [];
  for (let i = 0; i < 5; i++) {
    const d = await (await req(`/api/live/lines?since=${since}&limit=2`, { cookie: boss })).json() as { lines: { text: string }[]; next: number; more: boolean };
    got.push(...d.lines.map((l) => l.text)); since = d.next;
    if (!d.more) break;
  }
  assert.deepEqual(got, ["p0", "p1", "p2", "p3", "p4"]);
});

test("tokens: made on the admin page, read the API, can't make more, removed at once", async () => {
  const { req, signIn, post, ingest } = setup();
  const boss = await signIn("1:boss");
  await ingest({ streams: [stream()] });
  const made = await (await post("/api/tokens", { name: "agent" }, boss)).json() as { token: string };
  assert.match(made.token, /^dvr_/);
  const auth = { authorization: `Bearer ${made.token}` };
  assert.equal((await req("/api/live/streams", { headers: auth })).status, 200);
  assert.equal((await req("/api/tokens", { headers: auth })).status, 403);
  assert.equal((await req("/api/live/streams", { headers: { authorization: "Bearer dvr_nope" } })).status, 403);
  const list = await (await req("/api/tokens", { cookie: boss })).json() as { tokens: { id: number; name: string; lastUsed: number | null }[] };
  assert.equal(list.tokens[0]!.name, "agent");
  assert.ok(list.tokens[0]!.lastUsed);
  assert.equal(JSON.stringify(list).includes(made.token), false); // never shown again
  await post("/api/tokens/remove", { id: list.tokens[0]!.id }, boss);
  assert.equal((await req("/api/live/streams", { headers: auth })).status, 403);
  // Not from another site.
  const r = await req("/api/tokens", { method: "POST", cookie: boss, headers: { "content-type": "application/json", "x-dvr": "1", origin: "https://evil.example" }, body: "{}" });
  assert.equal(r.status, 403);
});

test("streams show as ended when the worker says so or goes quiet", async () => {
  const { ingest, req, signIn, advance } = setup();
  const boss = await signIn("1:boss");
  await ingest({ streams: [stream(), stream({ id: "kick-rec2", channel: "other", source: "embed", rank: 1 })] });
  const live = async () => ((await (await req("/api/live/streams", { cookie: boss })).json()) as { streams: { id: string; live: boolean; endedAt: number | null }[]; worker: { up: boolean } });
  assert.deepEqual((await live()).streams.map((s) => [s.id, s.live]), [["kick-rec1", true], ["kick-rec2", true]]);
  await ingest({ streams: [stream({ id: "kick-rec2", channel: "other", live: false })] });
  const d = await live();
  assert.deepEqual(d.streams.map((s) => [s.id, s.live]), [["kick-rec1", true], ["kick-rec2", false]]);
  assert.ok(d.streams[1]!.endedAt);
  advance(WORKER_GONE_MS + 1);
  const e = await live();
  assert.equal(e.worker.up, false);
  assert.equal(e.streams.some((s) => s.live), false);
});

test("the live page is for admins; others aren't sent round in circles", async () => {
  const { req, signIn } = setup();
  assert.match((await req("/live")).headers.get("location")!, /\/login\?next=/);
  assert.equal((await req("/live", { cookie: await signIn("2:other") })).headers.get("location"), "/dgg-dvr/auth/");
  const r = await req("/live", { cookie: await signIn("1:boss") });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /DGG DVR · LIVE/);
});

test("parseIngest refuses what it can't store", () => {
  assert.equal(typeof parseIngest(null), "string");
  assert.equal(typeof parseIngest({ lines: [{ stream: "kick-a", piece: -1, t: 0, text: "" }] }), "string");
  assert.equal(typeof parseIngest({ lines: [{ stream: "kick-a", piece: 1.5, t: 0, text: "" }] }), "string");
  assert.equal(typeof parseIngest({ streams: [{ id: "kick-a/../b", platform: "kick", channel: "x" }] }), "string");
  assert.equal(typeof parseIngest({ lines: Array(2001).fill({ stream: "kick-a", piece: 0, t: 0, text: "" }) }), "string");
  const ok = parseIngest({ streams: [{ id: "kick-a", platform: "kick", channel: "x" }], lines: [{ stream: "kick-a", piece: 0, t: 0, text: "" }] });
  assert.equal(typeof ok, "object");
});
