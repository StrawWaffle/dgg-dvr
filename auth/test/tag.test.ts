import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/db.ts";
import { clock, kickOf, parseClock, phrases, sameEnds, rowsText, sheetNote, startGap, uploadOf } from "../src/tag-lib.js";
import { setup, stream } from "./setup.ts";

const words = (piece: number, t: number, text: string, w?: number[]) => ({ stream: "kick-rec1", piece, t, text, ...(w ? { w } : {}) });

test("an LWOD editor gets the tagging page and Destiny's lines, and nothing of the admins'", async () => {
  const { req, signIn, ingest, post } = setup();
  await ingest({ streams: [stream(), stream({ id: "kick-other", channel: "someone", source: "embed" })],
    lines: [words(0, 1, "hello there", [0, 7]), { stream: "kick-other", piece: 0, t: 0, text: "private" }] });
  const admin = await signIn("1:Admin"), editor = await signIn("2:Editor"), searcher = await signIn("3:Searcher"), nobody = await signIn("4:Nobody");
  assert.equal((await post("/api/whitelist", { username: "Editor", role: "editor" }, admin)).status, 200);
  assert.equal((await post("/api/whitelist", { username: "Searcher" }, admin)).status, 200);

  assert.deepEqual(await (await req("/me", { cookie: editor })).json(), { user: "Editor", said: true, tag: true, admin: false });
  assert.equal((await req("/tag", { cookie: editor })).status, 200);
  const list = await (await req("/api/tag/streams", { cookie: editor })).json() as { streams: { id: string; live: boolean }[] };
  assert.deepEqual(list.streams.map((s) => [s.id, s.live]), [["kick-rec1", true]]);
  const got = await (await req("/api/tag/lines?stream=kick-rec1", { cookie: editor })).json() as { lines: { text: string; w: number[] }[]; next: number; more: boolean };
  assert.deepEqual(got.lines.map((l) => [l.text, l.w]), [["hello there", [0, 7]]]);
  assert.equal((await (await req(`/api/tag/lines?stream=kick-rec1&since=${got.next}`, { cookie: editor })).json() as typeof got).lines.length, 0);

  assert.equal((await req("/api/tag/lines?stream=kick-other", { cookie: editor })).status, 404);
  for (const path of ["/api/live/streams", "/api/live/lines", "/api/live/text?stream=kick-rec1", "/api/admin", "/api/tokens"]) {
    assert.equal((await req(path, { cookie: editor })).status, 403, path);
  }
  assert.equal((await post("/api/whitelist/role", { id: 2, role: "editor" }, editor)).status, 403);

  for (const cookie of [searcher, nobody]) {
    assert.equal((await req("/api/tag/streams", { cookie })).status, 403);
    assert.equal((await req("/api/tag/lines?stream=kick-rec1", { cookie })).status, 403);
    assert.equal((await req("/tag", { cookie })).headers.get("location"), "/dgg-dvr/auth/");
  }
  assert.equal((await req("/api/tag/streams")).status, 403);
  assert.match((await req("/tag")).headers.get("location")!, /\/login\?next=/);
  assert.equal((await req("/tag", { cookie: admin })).status, 200);
});

test("a role can be changed, and counts at once", async () => {
  const { req, signIn, post } = setup();
  const admin = await signIn("1:Admin"), who = await signIn("2:Someone");
  await post("/api/whitelist", { username: "Someone" }, admin);
  assert.equal((await req("/api/tag/streams", { cookie: who })).status, 403);
  const { list } = await (await req("/api/admin", { cookie: admin })).json() as { list: { id: number; role: string }[] };
  assert.equal(list[0]!.role, "search");
  assert.equal((await post("/api/whitelist/role", { id: list[0]!.id, role: "admin" }, admin)).status, 400);
  assert.equal((await post("/api/whitelist/role", { id: list[0]!.id, role: "editor" }, admin)).status, 200);
  assert.equal((await req("/api/tag/streams", { cookie: who })).status, 200);
  assert.equal((await post("/api/whitelist/remove", { id: list[0]!.id }, admin)).status, 200);
  assert.equal((await req("/api/tag/streams", { cookie: who })).status, 403);
  assert.equal((await post("/api/whitelist", { username: "x", role: "owner" }, admin)).status, 400);
});

test("a database from before roles and word times gets both, and keeps who's in", () => {
  const path = join(mkdtempSync(join(tmpdir(), "dvr-")), "auth.db");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE whitelist (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, username_lower TEXT NOT NULL, dgg_id TEXT UNIQUE,
              note TEXT NOT NULL DEFAULT '', added_by TEXT NOT NULL, added_at INTEGER NOT NULL);
            INSERT INTO whitelist (username, username_lower, added_by, added_at) VALUES ('A', 'a', 'x', 1);
            CREATE TABLE live_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, stream TEXT NOT NULL, piece INTEGER NOT NULL, t REAL NOT NULL,
              text TEXT NOT NULL, received INTEGER NOT NULL, UNIQUE (stream, piece));
            INSERT INTO live_lines (stream, piece, t, text, received) VALUES ('kick-a', 0, 1, 'x', 1);`);
  old.close();
  for (let i = 0; i < 2; i++) { // twice: the second start changes nothing
    const db = openDb(path);
    assert.equal((db.prepare("SELECT role FROM whitelist").get() as { role: string }).role, "search");
    assert.equal((db.prepare("SELECT w FROM live_lines").get() as { w: string | null }).w, null);
    db.close();
  }
});

test("lines are cut at pauses, with every word's own time", () => {
  const p = phrases([words(0, 10, "so I was thinking", [0, 2, 4, 9]), words(1, 13, "about this", [0, 3]), { ...words(2, 25, "old piece here"), w: null }]);
  assert.deepEqual(p.map((x) => [x.t, x.text, x.rough]), [[10, "so I was thinking", false], [13, "about this", false], [25, "old piece here", true]]);
  assert.deepEqual(p[1]!.words, [[13, "about"], [13.3, "this"]]);
  // One long breath: cut at the first short pause after five seconds, and after nine at the latest.
  const steady = phrases([words(0, 0, Array(40).fill("a").join(" "), Array.from({ length: 40 }, (_, i) => i * 3))]);
  assert.deepEqual(steady.map((x) => x.t), [0, 9]);
  const pause = phrases([words(0, 0, "a b c d", [0, 30, 58, 64].map((x, i) => (i ? x : 0)))]);
  assert.deepEqual(pause.map((x) => x.text), ["a", "b c d"]); // a silence, then a breath too soon for a line of its own
});

test("times and what's pasted", () => {
  assert.equal(startGap(1798410560, 1798410566), 0); // the sound of both said +1.1
  assert.equal(startGap(1000, 1600), -600);
  assert.equal(clock(15761), "04:22:41");
  assert.equal(clock(-3), "00:00:00");
  assert.deepEqual(["4:22:41", "22:41", "7", "x", "1:2:3:4", ""].map(parseClock), [15761, 1361, 7, null, null, null]);
  const rows = [{ t: 0, subject: "AFK", topic: "Intro" }, { t: 176.4, subject: '"Gaming"', topic: "two\tcells\nand a line " }];
  const length = '=INDIRECT("C"&ROW()+1)-INDIRECT("C"&ROW())';
  assert.equal(rowsText(rows), `00:00:00\t${length}\tAFK\tIntro\n00:02:56\t${length}\t"""Gaming"""\ttwo cells and a line`);
});

test("only what changed in the middle is redrawn", () => {
  assert.deepEqual(sameEnds(["a", "b", "c"], ["a", "b", "x", "c"]), [2, 1]);
  assert.deepEqual(sameEnds(["a", "a"], ["a", "a", "a"]), [2, 0]);
  assert.deepEqual(sameEnds([], ["a"]), [0, 0]);
});

test("the sheet's warning", () => {
  const now = { live: true, youtube: "rA9a4cjmBwE", chapters_checked: 1000, chapters: [[0, "x"]] };
  assert.equal(sheetNote(null, 1000), null);
  assert.equal(sheetNote(now, 1000), null); // the home server doesn't say where it is
  const none = sheetNote({ ...now, chapters_sheet: null }, 1060)!;
  assert.ok(none.warn && /isn't in the sheet yet/.test(none.text) && none.copy === "https://youtu.be/rA9a4cjmBwE");
  const tbd = sheetNote({ ...now, chapters_sheet: { state: "placeholder", link: "https://youtu.be/TBD3", row: 61 } }, 1060)!;
  assert.ok(tbd.warn && tbd.cell === "G61" && /still youtu\.be\/TBD3/.test(tbd.text) && tbd.copy);
  const fine = sheetNote({ ...now, chapters_sheet: { state: "live", link: "https://youtu.be/rA9a4cjmBwE", row: 79 } }, 1000)!;
  assert.deepEqual([fine.warn, fine.text], [false, "1 row in the sheet. Sheet read just now."]);
  assert.match(sheetNote({ ...now, chapters_sheet: null }, 1000 + 1800)!.text, /30 minutes ago/);
});

const row = (over: Record<string, unknown> = {}) => ({ id: "a1", t: 60, subject: "Watching", topic: "A video", sure: true, why: ["Open in his browser: youtube.com"], options: ["Else"], voice: 3, ...over });

test("suggested rows come from the home server only, and go to editors and admins only", async () => {
  const { req, signIn, ingest, post } = setup();
  await ingest({ streams: [stream(), stream({ id: "kick-other", channel: "someone", source: "embed" })], lines: [words(0, 1, "hello")] });
  const admin = await signIn("1:Admin"), editor = await signIn("2:Editor"), searcher = await signIn("3:Searcher"), nobody = await signIn("4:Nobody");
  await post("/api/whitelist", { username: "Editor", role: "editor" }, admin);
  await post("/api/whitelist", { username: "Searcher" }, admin);
  const send = (body: unknown, token = "i".repeat(40)) => req("/api/live/suggest", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = async (cookie?: string, id = "kick-rec1") => req(`/api/tag/suggestions?stream=${id}`, { cookie });

  assert.deepEqual(await (await get(editor)).json(), { rows: [], upto: null, updated: null });
  assert.equal((await send({ stream: "kick-rec1", upto: 100, rows: [row()] }, "x".repeat(40))).status, 401);
  assert.equal((await post("/api/live/suggest", { stream: "kick-rec1", upto: 100, rows: [row()] }, admin)).status, 401);
  assert.equal((await send({ stream: "kick-rec1", upto: 100, rows: [row()] })).status, 200);
  for (const cookie of [editor, admin]) assert.deepEqual(((await (await get(cookie)).json()) as { rows: unknown[] }).rows, [row()]);
  for (const cookie of [searcher, nobody, undefined]) assert.equal((await get(cookie)).status, 403);

  // The next round replaces the set; another channel's stream, or one not known, isn't taken.
  assert.equal((await send({ stream: "kick-rec1", upto: 400, rows: [row({ topic: "" }), row({ id: "b2", t: 300 })] })).status, 200);
  assert.equal(((await (await get(editor)).json()) as { rows: unknown[]; upto: number }).rows.length, 2);
  for (const s of ["kick-other", "kick-none"]) assert.equal((await send({ stream: s, upto: 1, rows: [] })).status, 404);
  for (const bad of [row({ t: -1 }), row({ id: "a b" }), row({ why: [1] }), row({ subject: "" }), null]) assert.equal((await send({ stream: "kick-rec1", upto: 1, rows: [bad] })).status, 400);
});

test("Whisper's line takes the place of Kick's caption and isn't replaced by it, and says nothing about the caption worker", async () => {
  const { req, signIn, ingest, advance } = setup();
  const admin = await signIn("1:Admin");
  await ingest({ streams: [stream()], lines: [words(0, 1, "helo their"), words(1, 13, "next")] });
  advance(10 * 60_000);
  await ingest({ streams: [], lines: [{ ...words(0, 1.2, "Hello there.", [0, 4]), via: "whisper" }] });
  const streams = await (await req("/api/tag/streams", { cookie: admin })).json() as { worker: { up: boolean } };
  assert.equal(streams.worker.up, false);
  await ingest({ streams: [stream()], lines: [words(0, 1, "helo their"), words(1, 13, "next one")] });
  const { lines } = await (await req("/api/tag/lines?stream=kick-rec1", { cookie: admin })).json() as { lines: { piece: number; text: string }[] };
  assert.deepEqual(lines.sort((a, b) => a.piece - b.piece).map((l) => l.text), ["Hello there.", "next one"]);
});

test("a stream's video: Kick's recording until it's deleted, then the upload it's in", async () => {
  const url = (id: string) => `https://stream.kick.com/a/ivs/v1/1/2/2027/1/1/21/36/${id}/media/hls/master.m3u8`;
  const recs = [["someone", 1, 2, 900, url("other")], ["destiny", 1, 2, 900, url("rec1")]];
  assert.equal(kickOf({ id: "kick-rec1" }, recs, 800), url("rec1"));
  assert.equal(kickOf({ id: "kick-rec1" }, recs, 900), null);
  assert.equal(kickOf({ id: "kick-rec" }, recs, 800), null);
  // 15 and 16 Dec 2026: one upload of two recordings, 78 seconds missing between them.
  const vods = [{ id: "joined", start: 1797366966, duration: 32972, joins: [[24212, 78]] }, { id: "next", start: 1797466966, duration: 5000 }, { id: "unknown", start: null, duration: 99 }];
  assert.deepEqual(uploadOf({ start: 1797366966 }, vods), { id: "joined", shift: 0 });
  assert.deepEqual(uploadOf({ start: 1797366966 + 24290 }, vods), { id: "joined", shift: 24212 });
  assert.deepEqual(uploadOf({ start: 1797466968 }, vods), { id: "next", shift: 2 });
  assert.equal(uploadOf({ start: 1797420000 }, vods), null);
  const r = await setup().req("/tag/hls.js");
  assert.match(r.headers.get("content-type")!, /javascript/);
  assert.match(await r.text(), /Hls/);
});
