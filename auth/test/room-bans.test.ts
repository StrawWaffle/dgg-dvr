import assert from "node:assert/strict";
import { test } from "node:test";
import { Bans, DAY, ipBlock } from "../src/bans.ts";
import { openDb } from "../src/db.ts";
import { setup } from "./setup.ts";

test("one connection: an IPv4 address, or an IPv6 household's", () => {
  assert.equal(ipBlock("203.0.113.7"), "203.0.113.7");
  assert.equal(ipBlock("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(ipBlock("2001:db8:1:2:aaaa::1"), ipBlock("2001:0DB8:1:2::ffff"));
  assert.notEqual(ipBlock("2001:db8:1:2::1"), ipBlock("2001:db8:1:3::1"));
  for (const bad of ["", "unknown", "1.2.3", "x::1"]) assert.equal(ipBlock(bad), null);
});

test("an IP ban keeps no address, and ends", () => {
  const db = openDb(":memory:"); let t = 1000;
  const b = new Bans(db, () => t);
  assert.ok(b.banIp("203.0.113.7", "Loud guest", 30, "spam", "boss"));
  assert.equal(b.banIp("nonsense", "x", 30, "", "boss"), false);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM room_ip_bans").all()).includes("203.0.113"));
  assert.deepEqual([b.mayJoin(null, "203.0.113.7"), b.mayJoin("7", "203.0.113.7"), b.mayJoin(null, "203.0.113.8")], [false, false, true]);
  t += 30 * DAY;
  assert.ok(b.mayJoin(null, "203.0.113.7"));
  assert.deepEqual(b.list().ips, []);
});

test("an admin bans by name from hosting or from rooms, and lifts it", async () => {
  const s = setup(), admin = await s.signIn("1:boss"), other = await s.signIn("7:Loud_One");
  const ban = (body: object, who = admin) => s.post("/api/rooms/ban", body, who);
  assert.equal((await ban({ username: "loud_one" }, other)).status, 403);
  assert.equal((await ban({ username: "stranger" })).status, 400);
  assert.equal((await ban({ username: "boss" })).status, 400); // not an admin
  assert.equal((await ban({ username: "@loud_one", level: "host", note: "spam" })).status, 200);
  const b = new Bans(s.db);
  assert.deepEqual([b.mayHost("7"), b.mayJoin("7", "1.1.1.1")], [false, true]);
  assert.equal((await ban({ username: "loud_one", level: "join" })).status, 200);
  assert.deepEqual([b.mayHost("7"), b.mayJoin("7", "1.1.1.1")], [false, false]);
  assert.equal((await ban({ ip: "203.0.113.7", who: "from the logs", days: 7 })).status, 200);
  const list = (await (await s.req("/api/rooms", { cookie: admin })).json()) as any;
  assert.deepEqual([list.accounts.map((x: any) => [x.username, x.level]), list.ips.map((x: any) => x.who)], [[["Loud_One", "join"]], ["from the logs"]]);
  assert.equal((await s.req("/api/rooms", { cookie: other })).status, 403);
  await s.post("/api/rooms/unban", { dggId: "7" }, admin); await s.post("/api/rooms/unban", { hash: list.ips[0].hash }, admin);
  assert.ok(b.mayHost("7") && b.mayJoin(null, "203.0.113.7"));
});
