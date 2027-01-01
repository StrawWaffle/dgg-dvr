import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanFlairs } from "../src/auth.ts";
import { Rooms, cleanName, cleanTape, placeAt, roomId } from "../src/rooms.ts";

const KEY = "k".repeat(24), TAPE = "v=zd97MibJM_Q";
const H = { dggId: "100", username: "Host" }, G = { dggId: "200", username: "G" };
function world(noHost = new Set<string>(), out = new Set<string>()) {
  let t = 1_000_000;
  const rooms = new Rooms(() => t, { mayHost: (a) => !!a && !noHost.has(a) && !out.has(a), mayJoin: (a, ip) => !(a && out.has(a)) && !out.has(ip) });
  const enter = (hello: object, user: { dggId: string; username: string; flairs?: string[] } | null = null, ip = "1.1.1.1") => {
    const got: any[] = []; let closed = false;
    const c = rooms.join({ send: (m) => got.push(structuredClone(m)), close: () => { closed = true; } }, { ip, user });
    c.message({ t: "hello", ...hello });
    return { got, c, last: (k: string) => got.filter((m) => m.t === k).at(-1), closed: () => closed, me: () => got.find((m) => m.t === "welcome")?.you as string };
  };
  return { rooms, enter, tick: (ms: number) => { t += ms; } };
}
const host = (w: ReturnType<typeof world>) => w.enter({ key: KEY, tape: TAPE, play: { at: 60, playing: true, rate: 1 } }, H);

test("a tape is only ever one of the player's own", () => {
  assert.equal(cleanTape("v=zd97MibJM_Q&t=5&room=x&evil=1"), TAPE);
  for (const bad of ["v=javascript:alert(1)", "kick=https://evil.example/a.m3u8", "", "title=x", null, 5]) assert.equal(cleanTape(bad), null);
  assert.equal(cleanName("  Some  One "), "Some One");
  for (const bad of ["", "<b>", "a".repeat(40), null, "\u202Eabc"]) assert.equal(cleanName(bad), null);
});

test("the link lets people in, only the key opens the room", () => {
  const w = world();
  assert.equal(w.enter({ room: roomId(KEY), name: "Early" }).last("no").why, "gone");
  const h = host(w), g = w.enter({ room: roomId(KEY), name: "Guest" });
  w.tick(5000);
  const late = w.enter({ room: roomId(KEY), name: "Late" }).last("welcome");
  assert.equal(placeAt(late.play, late.now), 65);
  assert.equal(late.tape, TAPE);
  assert.deepEqual(h.last("people").people.map((p: any) => [p.name, p.host, p.control, p.guest]), [["Host", true, true, false], ["Guest", false, false, true], ["Late", false, false, true]]);
  assert.ok(!JSON.stringify(g.got).includes(KEY));
});

test("only who has control moves the video; the host gives it, takes it and hands the room over", () => {
  const w = world(), h = host(w), g = w.enter({ room: roomId(KEY) }, G), t = w.enter({ room: roomId(KEY), name: "Typed" });
  h.c.message({ t: "host", id: t.me() });
  assert.match(h.last("note").text, /can't host/);
  g.c.message({ t: "play", at: 5, playing: false });
  assert.equal(h.last("play"), undefined);
  g.c.message({ t: "grant", id: g.me(), on: true });
  g.c.message({ t: "play", at: 5, playing: false });
  assert.equal(h.last("play"), undefined);
  h.c.message({ t: "grant", id: g.me(), on: true });
  g.c.message({ t: "play", at: 5, playing: false });
  assert.deepEqual([h.last("play").play.at, h.last("play").by], [5, g.me()]);
  h.c.message({ t: "host", id: g.me() });
  h.c.message({ t: "remove", id: g.me() });
  assert.equal(g.closed(), false);
  assert.deepEqual(h.last("people").people.map((p: any) => p.host), [false, true, false]);
});

test("another tape starts over; the same one with its start time known plays on", () => {
  const w = world(), h = host(w), g = w.enter({ room: roomId(KEY), name: "T" });
  w.tick(10_000);
  h.c.message({ t: "tape", tape: TAPE + "&start=1798667059", at: 0 });
  assert.equal(placeAt(g.last("tape").play, 1_010_000), 70);
  h.c.message({ t: "tape", tape: "v=dQw4w9WgXcQ", at: 3 });
  assert.deepEqual([g.last("tape").tape, g.last("tape").play.at, g.last("tape").play.playing], ["v=dQw4w9WgXcQ", 3, false]);
});

test("somebody removed stays out", () => {
  const w = world(), h = host(w), g = w.enter({ room: roomId(KEY), name: "G" }, null, "2.2.2.2");
  h.c.message({ t: "remove", id: g.me() });
  assert.ok(g.closed());
  g.c.message({ t: "say", text: "still here?" });
  assert.equal(h.last("said"), undefined);
  assert.equal(w.enter({ room: roomId(KEY), name: "Other" }, null, "2.2.2.2").last("no").why, "removed");
});

test("names: an account's is its own, a typed one is marked and never doubled", () => {
  const w = world(), h = host(w);
  w.enter({ room: roomId(KEY), name: "ignored" }, { dggId: "7", username: "Destiny" });
  w.enter({ room: roomId(KEY), name: "destiny" });
  assert.deepEqual(h.last("people").people.slice(1).map((p: any) => [p.name, p.guest]), [["Destiny", false], ["destiny 2", true]]);
});

test("chat: kept for who comes later, cut to length, not too fast", () => {
  const w = world(), h = host(w);
  for (let i = 0; i < 9; i++) h.c.message({ t: "say", text: ` m${i}\n` });
  assert.equal(h.got.filter((m) => m.t === "said").length, 6);
  w.tick(1500); h.c.message({ t: "say", text: "x".repeat(900) });
  const said = w.enter({ room: roomId(KEY), name: "L" }).last("welcome").said;
  assert.deepEqual([said.length, said[0].text, said.at(-1).text.length], [7, "m0", 500]);
});

test("a dropped connection comes back as the same person", () => {
  const w = world(), h = host(w), g = w.enter({ room: roomId(KEY), name: "G" });
  const back = h.last("welcome").back, id = h.me();
  h.c.gone(); w.tick(5000); w.rooms.sweep();
  assert.ok(!g.last("people").people.some((p: any) => p.host)); // the host has half a minute
  const again = w.enter({ room: roomId(KEY), back }, H);
  assert.equal(again.me(), id);
  assert.ok(again.last("welcome").people.find((p: any) => p.id === id).host);
});

test("a host who is gone passes the room on; an empty room waits, then goes", () => {
  const w = world(), h = host(w), t = w.enter({ room: roomId(KEY), name: "Typed" }), g = w.enter({ room: roomId(KEY) }, G);
  h.c.gone(); w.tick(31_000); w.rooms.sweep();
  assert.deepEqual(g.last("people").people.map((p: any) => [p.name, p.host]), [["Typed", false], ["G", true]]);
  t.c.gone();
  g.c.gone();
  w.tick(60_000); w.rooms.sweep();
  assert.equal(w.rooms.rooms.size, 1);
  assert.equal(w.rooms.rooms.get(roomId(KEY))!.play.playing, false);
  w.tick(600_000); w.rooms.sweep();
  assert.equal(w.rooms.rooms.size, 0);
  assert.ok(host(w).last("welcome")); // and its host can open it again
});

test("a room with only guests in it closes after an hour without a host", () => {
  const w = world(), h = host(w), t = w.enter({ room: roomId(KEY), name: "Typed" });
  h.c.gone(); w.tick(31_000); w.rooms.sweep();
  assert.match(t.last("note").text, /closes in an hour/);
  w.tick(50 * 60_000); w.rooms.sweep();
  const g = w.enter({ room: roomId(KEY) }, G); w.rooms.sweep(); // somebody signed in: the hour starts over
  assert.ok(g.last("people").people.at(-1).host);
  g.c.gone(); w.tick(31_000); w.rooms.sweep();
  w.tick(50 * 60_000); w.rooms.sweep();
  assert.equal(t.closed(), false);
  w.tick(11 * 60_000); w.rooms.sweep();
  assert.equal(t.last("no").why, "hostless"); assert.ok(t.closed());
  assert.equal(w.rooms.rooms.size, 0);
  assert.ok(host(w).last("welcome"));
});

test("only an account makes a room or hosts one, and a banned one doesn't", () => {
  const banned = new Set<string>(), w = world(banned);
  assert.equal(w.enter({ key: KEY, tape: TAPE, name: "Typed" }).last("no").why, "signin");
  const h = host(w), t = w.enter({ room: roomId(KEY), name: "Typed" });
  banned.add(H.dggId); w.rooms.enforce();
  assert.deepEqual(h.last("people").people.map((p: any) => [p.host, p.control]), [[false, false], [false, false]]); // nobody left who may
  h.c.message({ t: "play", at: 1, playing: false });
  assert.equal(t.last("play"), undefined);
  assert.equal(w.enter({ key: "z".repeat(24), tape: TAPE }, H).last("no").why, "banned");
  const g = w.enter({ room: roomId(KEY) }, G); w.rooms.sweep();
  assert.ok(g.last("people").people.at(-1).host);
  assert.deepEqual(w.rooms.peek(roomId(KEY)), { tape: TAPE, guests: "talk" });
});

test("the host decides what guests may do", () => {
  const w = world(), h = host(w), g = w.enter({ room: roomId(KEY), name: "Guest" }), s = w.enter({ room: roomId(KEY) }, G);
  g.c.message({ t: "guests", guests: "no" });
  h.c.message({ t: "guests", guests: "watch" });
  g.c.message({ t: "say", text: "hi" }); s.c.message({ t: "say", text: "hello" });
  assert.deepEqual(h.got.filter((m) => m.t === "said").map((m) => m.said.text), ["hello"]);
  assert.match(g.last("note").text, /signed in/);
  h.c.message({ t: "guests", guests: "no" });
  assert.equal(g.last("no").why, "members"); assert.ok(g.closed()); assert.equal(s.closed(), false);
  assert.equal(w.enter({ room: roomId(KEY), name: "Guest" }).last("no").why, "members");
  h.c.message({ t: "guests", guests: "talk" });
  assert.ok(w.enter({ room: roomId(KEY), name: "Guest" }).last("welcome")); // it was no ban
});

test("kept out of every room: an account, or a connection", () => {
  const out = new Set<string>(), w = world(new Set(), out), h = host(w), g = w.enter({ room: roomId(KEY), name: "Guest" }, null, "9.9.9.9");
  const seen = w.rooms.list()[0]!;
  assert.deepEqual(seen.people.map((p) => p.name), ["Host", "Guest"]);
  assert.ok(!JSON.stringify(seen).includes("9.9.9.9"));
  assert.equal(w.rooms.find(seen.id, g.me())!.ip, "9.9.9.9");
  out.add("9.9.9.9"); w.rooms.enforce();
  assert.equal(g.last("no").why, "out");
  assert.equal(w.enter({ room: roomId(KEY), name: "Again" }, null, "9.9.9.9").last("no").why, "out");
  out.add(H.dggId); w.rooms.enforce();
  assert.ok(h.closed());
});

test("flairs: the ones chat shows, for who signed in; a guest has none", () => {
  assert.deepEqual(cleanFlairs(["flair13", "flair13", "admin", "protected", "<b>", 5, "flair42 x"]), ["flair13", "admin"]);
  assert.deepEqual([cleanFlairs(null), cleanFlairs("flair1")], [[], []]);
  const w = world(), h = w.enter({ key: KEY, tape: TAPE, play: {} }, { ...H, flairs: ["flair13"] }), g = w.enter({ room: roomId(KEY), name: "Guest", flairs: ["admin"] });
  h.c.message({ t: "say", text: "hi" }); g.c.message({ t: "say", text: "hello", flairs: ["admin"] });
  assert.deepEqual(h.got.filter((m) => m.t === "said").map((m) => m.said.flairs), [["flair13"], []]);
  assert.deepEqual(h.last("people").people.map((p: any) => p.flairs), [["flair13"], []]);
});

test("who comes later hears where the room began, also after it skipped an intro or went live", () => {
  const w = world(), h = host(w), from = () => w.enter({ room: roomId(KEY), name: "Late" }).last("welcome").from;
  assert.equal(from(), 60);
  w.tick(30_000); h.c.message({ t: "play", at: 400, playing: true, rate: 1 });
  assert.equal(from(), 400); // the first two minutes: that was an intro
  w.tick(600_000); h.c.message({ t: "play", at: 3000, playing: true, rate: 1 });
  assert.equal(from(), 400);
  h.c.message({ t: "play", at: 100, playing: true, rate: 1 });
  assert.equal(from(), 100);
  h.c.message({ t: "tape", tape: "v=NJg94wHfHKI", at: 0 });
  w.tick(200_000); h.c.message({ t: "play", at: 2_657_829, playing: true, rate: 1 }); // a live stream, weeks in
  assert.equal(from(), 2_657_829);
  h.c.message({ t: "tape", tape: "v=NJg94wHfHKI&nochat=1", at: 5 });
  assert.equal(h.last("tape").tape, "v=NJg94wHfHKI&nochat=1");
  assert.equal(from(), 2_657_829); // the same tape
});
