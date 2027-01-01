import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp, saidFile } from "../src/app.ts";
import { codeChallenge, safeNext } from "../src/auth.ts";
import { openDb } from "../src/db.ts";
import { readEnv } from "../src/env.ts";
import { StreamLimit } from "../src/limit.ts";

const ORIGIN = "https://strawwaffle.dev";

/** An app with destiny.gg faked: each code signs in as the account it names ("<id>:<username>"). */
const quiet = () => {};

/** The state cookie /login sets, as the browser sends it back. */
const stateCookieOf = (r: Response) => /dvr_oauth_state=[^;]+/.exec(r.headers.get("set-cookie") ?? "")![0];

function setup(perHour = 3, admins: Record<string, string> = { ADMIN_DGG_USER_IDS: "1" }) {
  const env = readEnv({
    DGG_CLIENT_ID: "id", DGG_CLIENT_SECRET: "secret", DGG_REDIRECT_URI: `${ORIGIN}/dgg-dvr/auth/callback`,
    DB_PATH: ":memory:", STREAMS_PER_HOUR: String(perHour), ...admins,
  }, quiet);
  const db = openDb(env.dbPath);
  let t = 1_000_000;
  const tokens = new Map<string, string>();
  let lastMark = false;
  const http = (async (input: string | URL | Request) => {
    const u = new URL(String(input));
    if (u.pathname === "/oauth/token") {
      const tok = `tok-${tokens.size}`;
      tokens.set(tok, u.searchParams.get("code")!);
      return Response.json({ access_token: tok });
    }
    const [userId, username] = tokens.get(u.searchParams.get("token")!)!.split(":");
    return Response.json({ userId: Number(userId), username, features: ["flair13", "protected"] });
  }) as typeof fetch;
  const app = createApp({ db, env, http, now: () => t, limit: new StreamLimit(perHour) });
  const req = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", "strawwaffle.dev");
    if (init.cookie) headers.set("cookie", init.cookie);
    return app.request(`${ORIGIN}/dgg-dvr/auth${path}`, { ...init, headers });
  };
  /** Signs in as this account; returns the cookie. */
  const signIn = async (account: string) => {
    const r = await req("/login?next=/dgg-dvr/");
    const state = new URL(r.headers.get("location")!).searchParams.get("state")!;
    const cb = await req(`/callback?code=${encodeURIComponent(account)}&state=${state}`, { cookie: stateCookieOf(r) });
    assert.equal(cb.status, 200);
    const html = await cb.text();
    assert.match(html, /location\.replace\("\/dgg-dvr\/"\)/);
    // The browser is marked only for people who may search.
    lastMark = html.includes('setItem("dvr:said"');
    const c = /dvr_session=([^;]+)/.exec(cb.headers.get("set-cookie") ?? "");
    assert.ok(c, "a session cookie");
    return `dvr_session=${c[1]}`;
  };
  const me = async (cookie?: string) => (await req("/me", { cookie })).json() as Promise<{ user: string | null; said: boolean; admin: boolean }>;
  const check = (uri: string, cookie?: string, ip = "1.1.1.1") =>
    Promise.resolve(req("/check", { cookie, headers: { "x-forwarded-uri": uri, "cf-connecting-ip": ip } })).then((r) => r.status);
  const post = (path: string, body: unknown, cookie: string, headers: Record<string, string> = { "x-dvr": "1", origin: ORIGIN }) =>
    req(path, { method: "POST", cookie, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { req, signIn, me, check, post, db, mark: () => lastMark, advance: (ms: number) => { t += ms; } };
}

test("the login sends destiny.gg's own code challenge", async () => {
  const { req } = setup();
  const u = new URL((await req("/login")).headers.get("location")!);
  assert.equal(u.origin, "https://www.destiny.gg");
  assert.equal(u.searchParams.get("client_id"), "id");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  // A known value: base64 of the hex digest itself, not of the bytes.
  assert.equal(codeChallenge("v", "s"), Buffer.from(
    (await import("node:crypto")).createHash("sha256").update("v" + (await import("node:crypto")).createHash("sha256").update("s").digest("hex")).digest("hex"),
  ).toString("base64"));
});

test("a state works once", async () => {
  const { req } = setup();
  const login = await req("/login");
  const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
  const cookie = stateCookieOf(login);
  assert.match((await req(`/callback?code=1:a&state=${state}`, { cookie })).headers.get("set-cookie") ?? "", /dvr_session=/);
  const again = await req(`/callback?code=1:a&state=${state}`, { cookie });
  assert.match(again.headers.get("location")!, /error=/);
});

test("a sign-in completes only in the browser that started it", async () => {
  const { req } = setup();
  const login = await req("/login");
  const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
  // The state cookie: HttpOnly, Secure, Lax, only for the callback, short-lived.
  const set = login.headers.get("set-cookie")!;
  assert.match(set, /^dvr_oauth_state=/);
  for (const flag of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i, /Path=\/dgg-dvr\/auth\/callback/i, /Max-Age=300/i]) assert.match(set, flag);
  // Someone else's callback link, opened in a browser without the cookie or with another sign-in's: refused.
  const other = stateCookieOf(await req("/login"));
  for (const cookie of [undefined, other]) {
    const r = await req(`/callback?code=1:a&state=${state}`, { cookie });
    assert.match(r.headers.get("location")!, /error=/);
    assert.doesNotMatch(r.headers.get("set-cookie") ?? "", /dvr_session=/);
  }
  // Refused without using it up: the browser that started it still finishes.
  const ok = await req(`/callback?code=1:a&state=${state}`, { cookie: stateCookieOf(login) });
  assert.equal(ok.status, 200);
  const cookies = ok.headers.getSetCookie();
  const session = cookies.find((c) => c.startsWith("dvr_session="))!;
  for (const flag of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i, /Path=\/dgg-dvr(;|$)/i]) assert.match(session, flag);
  assert.ok(cookies.some((c) => /^dvr_oauth_state=;/.test(c) && /Max-Age=0/i.test(c)), "the state cookie is cleared");
});

test("admins by destiny.gg user id: a rename keeps them, someone taking the name doesn't get in", async () => {
  const { signIn, me } = setup(3, { ADMIN_DGG_USER_IDS: " 1, 42 ", ADMIN_USERNAMES: "boss" });
  assert.equal((await me(await signIn("1:boss"))).admin, true);
  assert.equal((await me(await signIn("1:renamed"))).admin, true);
  assert.equal((await me(await signIn("42:someone"))).admin, true);
  // ADMIN_USERNAMES is ignored once ids are set.
  assert.equal((await me(await signIn("7:boss"))).admin, false);
});

test("without ids, ADMIN_USERNAMES still works, with a warning", async () => {
  const warned: string[] = [];
  const env = readEnv({ DB_PATH: ":memory:", ADMIN_USERNAMES: "Boss" }, (m) => warned.push(m));
  assert.equal(env.adminIds.size, 0);
  assert.ok(warned.some((m) => /ADMIN_DGG_USER_IDS/.test(m)), "says to set the ids");
  const { signIn, me } = setup(3, { ADMIN_USERNAMES: "Boss" });
  assert.equal((await me(await signIn("1:boss"))).admin, true);
  assert.equal((await me(await signIn("2:other"))).admin, false);
});

test("a malformed id is ignored with a warning, and doesn't turn off the username fallback", () => {
  const warned: string[] = [];
  const env = readEnv({ DB_PATH: ":memory:", ADMIN_DGG_USER_IDS: "boss", ADMIN_USERNAMES: "Boss" }, (m) => warned.push(m));
  assert.equal(env.adminIds.size, 0);
  assert.ok(warned.some((m) => /isn't a destiny.gg user id/.test(m)));
  assert.ok(warned.some((m) => /picked by username/.test(m)));
  const both: string[] = [];
  readEnv({ DB_PATH: ":memory:", ADMIN_DGG_USER_IDS: "1", ADMIN_USERNAMES: "Boss" }, (m) => both.push(m));
  assert.ok(both.some((m) => /ADMIN_USERNAMES is ignored/.test(m)));
});

test("the admin page shows user ids and who's an admin", async () => {
  const { signIn, req } = setup();
  const boss = await signIn("1:boss");
  await signIn("2:other");
  const d = await (await req("/api/admin", { cookie: boss })).json() as { users: { dggId: string; admin: boolean }[]; byIds: boolean };
  assert.equal(d.byIds, true);
  assert.deepEqual(d.users.map((u) => [u.dggId, u.admin]).sort(), [["1", true], ["2", false]]);
  assert.match(await (await req("/admin", { cookie: boss })).text(), /user id <code>1<\/code>/);
});

test("signed in but not listed: no search", async () => {
  const { signIn, me } = setup();
  assert.deepEqual(await me(), { user: null, said: false, tag: false, admin: false });
  assert.deepEqual(await me(await signIn("7:someone")), { user: "someone", said: false, tag: false, admin: false });
});

test("admins search and run the list; others can't", async () => {
  const { signIn, me, post, req } = setup();
  const boss = await signIn("1:boss");
  assert.deepEqual(await me(boss), { user: "boss", said: true, tag: true, admin: true });
  const other = await signIn("2:other");
  assert.equal((await post("/api/whitelist", { username: "x" }, other)).status, 403);
  assert.equal((await req("/api/admin", { cookie: other })).status, 403);
  assert.equal((await req("/admin", { cookie: other })).status, 302);
  assert.equal((await req("/admin", { cookie: boss })).status, 200);
  // A change without the page's header or from another site is refused.
  assert.equal((await post("/api/whitelist", { username: "x" }, boss, { origin: ORIGIN })).status, 403);
  assert.equal((await post("/api/whitelist", { username: "x" }, boss, { "x-dvr": "1", origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/api/whitelist", { username: "x" }, boss)).status, 200);
});

test("listed by name, then bound to the account at its first sign-in", async () => {
  const { signIn, me, post, req } = setup();
  const boss = await signIn("1:boss");
  assert.equal((await post("/api/whitelist", { username: "Bob", note: "mod" }, boss)).status, 200);
  assert.equal((await post("/api/whitelist", { username: "bob" }, boss)).status, 409);
  assert.equal((await post("/api/whitelist", { username: "not a name!" }, boss)).status, 400);
  assert.equal((await me(await signIn("5:bob"))).said, true);
  // Bob renames: still in, by the account.
  assert.equal((await me(await signIn("5:robert"))).said, true);
  // Someone else takes the name bob later: not in.
  assert.equal((await me(await signIn("6:bob"))).said, false);
  const d = await (await req("/api/admin", { cookie: boss })).json() as { list: { username: string; current: string }[] };
  assert.deepEqual(d.list.map((w) => [w.username, w.current]), [["Bob", "robert"]]);
});

test("added after signing in: in straight away; removed: out straight away", async () => {
  const { signIn, me, post, req } = setup();
  const boss = await signIn("1:boss");
  const carol = await signIn("9:Carol");
  assert.equal((await me(carol)).said, false);
  await post("/api/whitelist", { username: "carol" }, boss);
  assert.equal((await me(carol)).said, true);
  const d = await (await req("/api/admin", { cookie: boss })).json() as { list: { id: number }[] };
  await post("/api/whitelist/remove", { id: d.list[0]!.id }, boss);
  assert.equal((await me(carol)).said, false);
});

test("the search index is for those let in; a stream's lines for anyone, so many streams an hour", async () => {
  const { signIn, check, post, advance } = setup(3);
  assert.equal(await check("/dgg-dvr/data/said/index.json"), 403);
  assert.equal(await check("/dgg-dvr/data/said/i/12.txt?v=abc"), 403);
  for (const id of ["a", "b", "c"]) assert.equal(await check(`/dgg-dvr/data/said/t/${id}/0.txt?v=h`), 200);
  // More hours of a stream already read: free.
  assert.equal(await check("/dgg-dvr/data/said/t/a/5.txt"), 200);
  assert.equal(await check("/dgg-dvr/data/said/t/d/0.txt"), 429);
  assert.equal(await check("/dgg-dvr/data/said/t/d/0.txt", undefined, "2.2.2.2"), 200); // per IP
  advance(3600_000);
  assert.equal(await check("/dgg-dvr/data/said/t/d/0.txt"), 200);
  // Let in: no limit, and the index.
  const boss = await signIn("1:boss");
  await post("/api/whitelist", { username: "dan" }, boss);
  const dan = await signIn("3:dan");
  assert.equal(await check("/dgg-dvr/data/said/index.json", dan), 200);
  for (const id of ["p", "q", "r", "s", "t"]) assert.equal(await check(`/dgg-dvr/data/said/t/${id}/0.txt`, dan), 200);
  assert.equal(await check("/dgg-dvr/other.json"), 404);
  // Every stream's index (all/) is for admins; search access gets Destiny's only.
  assert.equal(await check("/dgg-dvr/data/said/all/index.json", dan), 403);
  assert.equal(await check("/dgg-dvr/data/said/all/i/3.txt", dan), 403);
  assert.equal(await check("/dgg-dvr/data/said/all/index.json"), 403);
  assert.equal(await check("/dgg-dvr/data/said/all/index.json", boss), 200);
  assert.equal(await check("/dgg-dvr/data/said/index.json", boss), 200);
});

test("sign-out ends the session", async () => {
  const { signIn, me, req } = setup();
  const c = await signIn("1:boss");
  assert.equal((await req("/logout", { method: "POST", cookie: c })).status, 403); // no origin
  const r = await req("/logout", { method: "POST", cookie: c, headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" } });
  assert.equal(r.status, 303);
  assert.equal((await me(c)).user, null);
});

test("saidFile", () => {
  assert.deepEqual(saidFile("/dgg-dvr/data/said/t/kick-AbC/3.txt?v=1"), { kind: "stream", id: "kick-AbC" });
  assert.deepEqual(saidFile("/dgg-dvr/data/said/index.json"), { kind: "index" });
  assert.deepEqual(saidFile("/dgg-dvr/data/said/all/i/2.txt?v=1"), { kind: "all" });
  // Dot segments resolve before the check: this asks for the index.
  assert.deepEqual(saidFile("/dgg-dvr/data/said/t/../index.json"), { kind: "index" });
  // An encoded ../ is refused outright.
  assert.equal(saidFile("/dgg-dvr/data/said/t/a%2F..%2F..%2Fx/0.txt"), null);
  assert.equal(saidFile("/elsewhere"), null);
  assert.equal(saidFile(undefined), null);
});

test("next can't leave the DVR", () => {
  for (const bad of ["https://evil.example/", "//evil.example/", "/dgg-dvr//evil.example", "/other/", "/dgg-dvr/\\evil.example"]) assert.equal(safeNext(bad), "", bad);
  assert.equal(safeNext("/dgg-dvr/?q=x"), "/dgg-dvr/?q=x");
});

test("without an OAuth app: no sign-in, and the files are still guarded", async () => {
  const env = readEnv({ DB_PATH: ":memory:", STREAMS_PER_HOUR: "1" }, quiet);
  const app = createApp({ db: openDb(env.dbPath), env });
  const r = await app.request("https://strawwaffle.dev/dgg-dvr/auth/login");
  assert.match(r.headers.get("location")!, /error=/);
  const check = (uri: string) => app.request("https://strawwaffle.dev/dgg-dvr/auth/check", { headers: { "x-forwarded-uri": uri, "cf-connecting-ip": "1.1.1.1" } });
  assert.equal((await check("/dgg-dvr/data/said/index.json")).status, 403);
  assert.equal((await check("/dgg-dvr/data/said/t/a/0.txt")).status, 200);
  assert.equal((await check("/dgg-dvr/data/said/t/b/0.txt")).status, 429);
});

test("the sign-in page with or without the slash, never cached", async () => {
  const { req } = setup();
  for (const path of ["/", ""]) {
    const r = await req(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("coming back from destiny.gg marks the browser only for people let in, admins as \"all\"", async () => {
  const { signIn, mark, req, post } = setup();
  const boss = await signIn("1:boss");
  assert.equal(mark(), true);
  assert.match(await (await req("/", { cookie: boss })).text(), /setItem\("dvr:said", "all"\)/);
  await post("/api/whitelist", { username: "sam" }, boss);
  assert.match(await (await req("/", { cookie: await signIn("4:sam") })).text(), /setItem\("dvr:said", "1"\)/);
  await signIn("2:nobody");
  assert.equal(mark(), false);
});

test("every sign-in page says what's kept", async () => {
  const { req, signIn, post } = setup();
  const boss = await signIn("1:boss");
  await post("/api/whitelist", { username: "in" }, boss);
  for (const cookie of [undefined, boss, await signIn("2:in"), await signIn("3:out")]) {
    assert.match(await (await req("/", { cookie })).text(), /PRIVACY[\s\S]*dvr_session[\s\S]*in memory only/);
  }
});
