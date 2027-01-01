import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./setup.ts";

test("an admin bans an account from hosting, and lifts it", async () => {
  const s = setup(), admin = await s.signIn("1:boss"), other = await s.signIn("7:Loud_One");
  assert.equal((await s.post("/api/room-bans", { username: "loud_one" }, other)).status, 403);
  assert.equal((await s.post("/api/room-bans", { username: "stranger" }, admin)).status, 404);
  assert.equal((await s.post("/api/room-bans", { username: "@loud_one", note: "spam" }, admin)).status, 200);
  const list = async () => ((await (await s.req("/api/room-bans", { cookie: admin })).json()) as any).list;
  assert.deepEqual((await list()).map((b: any) => [b.dggId, b.username, b.note]), [["7", "Loud_One", "spam"]]);
  assert.equal((await s.req("/api/room-bans", { cookie: other })).status, 403);
  assert.equal((await s.post("/api/room-bans/remove", { dggId: "7" }, admin)).status, 200);
  assert.deepEqual(await list(), []);
});
