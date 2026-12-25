// A server with an in-memory database, for the live and tagging tests: sign in as "<id>:<name>", send as the worker.
import { createApp } from "../src/app.ts";
import { openDb } from "../src/db.ts";
import { readEnv } from "../src/env.ts";

export const ORIGIN = "https://strawwaffle.dev";
const INGEST = "i".repeat(40);

export function setup(admins: Record<string, string> = { ADMIN_DGG_USER_IDS: "1" }, db = openDb(":memory:")) {
  const env = readEnv({
    DGG_CLIENT_ID: "id", DGG_CLIENT_SECRET: "secret", DB_PATH: ":memory:", LIVE_INGEST_TOKEN: INGEST, ...admins,
  }, () => {});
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
    const cookie = /dvr_oauth_state=[^;]+/.exec(r.headers.get("set-cookie") ?? "")![0];
    const cb = await req(`/callback?code=${encodeURIComponent(account)}&state=${state}`, { cookie });
    return `dvr_session=${/dvr_session=([^;]+)/.exec(cb.headers.get("set-cookie") ?? "")![1]}`;
  };
  const ingest = (body: unknown, token = INGEST) => req("/api/live/ingest", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const post = (path: string, body: unknown, cookie: string) => req(path, {
    method: "POST", cookie, headers: { "content-type": "application/json", "x-dvr": "1", origin: ORIGIN }, body: JSON.stringify(body),
  });
  return { req, signIn, ingest, post, db, advance: (ms: number) => { t += ms; } };
}

export const stream = (over: Record<string, unknown> = {}) =>
  ({ id: "kick-rec1", platform: "kick", channel: "destiny", title: "Stream", start: 1_000_000, source: "destiny", rank: 0, live: true, ...over });
