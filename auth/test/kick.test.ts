import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { sha256hex } from "../src/auth.ts";
import { openDb } from "../src/db.ts";
import { readEnv } from "../src/env.ts";

const ID = (n: number) => `01a2cdc2-7920-7bba-9d4e-${String(n).padStart(12, "0")}`;

test("a pasted Kick VOD: signed in only, so many an hour each, the same one again free", async () => {
  const db = openDb(":memory:"), T = "i".repeat(40), asked: [string, string | null][] = [];
  for (const id of ["7", "8"]) {
    db.prepare("INSERT INTO users VALUES (?, ?, 0, 0)").run(id, `u${id}`);
    db.prepare("INSERT INTO sessions VALUES (?, ?, 0, 1e15)").run(sha256hex(`t${id}`), id);
  }
  let answer = () => Response.json({ src: "x" });
  const http = (async (u: string, o: RequestInit) => { asked.push([String(u), new Headers(o.headers).get("authorization")]); return answer(); }) as unknown as typeof fetch;
  const app = createApp({ db, env: readEnv({ LIVE_INGEST_TOKEN: T, KICK_PER_HOUR: "3" }, () => {}), http, now: () => 1000 });
  const get = (path: string, who?: string) => app.request(`https://strawwaffle.dev/dgg-dvr/auth/api/kick-video/${path}`, { headers: who ? { cookie: `dvr_session=t${who}` } : {} });
  assert.equal((await get(`destiny/${ID(1)}`)).status, 401);
  assert.equal(asked.length, 0);
  assert.equal((await get(`destiny/${ID(1)}`, "7")).status, 200);
  assert.deepEqual(asked[0], [`https://dgg-dvr-stremio.strawwaffle.dev/kick-video/destiny/${ID(1)}`, `Bearer ${T}`]);
  for (const bad of ["a%2F..%2Fb/" + ID(1), "destiny/123", "Destiny%20x/" + ID(1)]) assert.equal((await get(bad, "7")).status, 400, bad);
  const codes = []; for (const n of [1, 2, 3, 4]) codes.push((await get(`destiny/${ID(n)}`, "7")).status);
  assert.deepEqual(codes, [200, 200, 200, 429]);
  assert.equal((await get(`destiny/${ID(4)}`, "8")).status, 200); // somebody else's own share
  answer = () => new Response("{}", { status: 404 });
  assert.equal((await get(`destiny/${ID(5)}`, "8")).status, 404);
});
