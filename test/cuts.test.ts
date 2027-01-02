import { describe, expect, it } from "vitest";
import { asks, clockOf, cutChat, cutPolls, cutReads, editsFrom, momentAt, stretches, type Cut } from "../src/lib/cuts";

// A teaser from later on, the start, a jump ahead, then 20 s from elsewhere, and another day.
const CUTS: Cut[] = [[0, 30, 5000], [30, 130, 1000.4], [130, 200, 1200.4], [220, 300, 90000]];
const say = (ts: number, text: string) => ({ ts, n: 0, nick: "a", text, flairs: [] });

describe("a video cut from streams", () => {
  it("knows the moment each second shows", () => {
    expect([0, 29, 30, 129, 130, 210, 220, 999].map((t) => Math.round(momentAt(CUTS, t) * 10) / 10)).toEqual([5000, 5029, 1000.4, 1099.4, 1200.4, 1270.4, 90000, 90080]);
  });
  it("puts chat where its moment is in the video, and leaves out what was cut", () => {
    const start = clockOf(CUTS), chat = cutChat(stretches(CUTS), [say(1001, "first"), say(1150, "cut"), say(1201, "after"), say(5010, "teaser"), say(90010, "next day")]);
    expect(chat.map((m) => [m.ts - start, m.text])).toEqual([[10, "teaser"], [31, "first"], [131, "after"], [230, "next day"]]);
  });
  it("only takes a part of the video", () => {
    expect(stretches(CUTS, 100, 140)).toEqual([{ from: 1070.4, to: 1100.4, add: 4030 }, { from: 1200.4, to: 1210.4, add: 3930 }]);
  });
  it("asks for stretches near each other at once", () => {
    expect(asks(stretches(CUTS), 1800)).toEqual([[1000, 1271], [5000, 5030], [90000, 90080]]);
    expect(asks([{ from: 0, to: 1000, add: 0 }, { from: 1100, to: 2000, add: 0 }], 1800)).toEqual([[0, 1000], [1100, 2000]]);
  });
  it("polls and donations read out", () => {
    const start = clockOf(CUTS), s = stretches(CUTS);
    expect(cutPolls(s, [[1050, 30, "q", [], [], 0, "a"], [1150, 30, "q", [], [], 0, "a"]]).map((p) => p[0] - start)).toEqual([80]);
    // Began before the cut in and is heard from there; another runs into a cut out.
    expect(cutReads(s, [[1190, 20, "a", 0, "", 1], [1090, 20, "b", 0, "", 2]], 5).map((r) => [Math.round(r[0] - start + 5), Math.round(r[1]), r[2]])).toEqual([[125, 5, "b"], [130, 15, "a"]]);
  });
  it("lists a stream's videos", () => {
    const e = { t: "x", p: 1, d: 300, c: CUTS };
    expect(editsFrom({ x: e }, 900, 2000).map((v) => [v.id, v.at])).toEqual([["x", 1000.4]]);
    expect(editsFrom({ x: e }, 4000, 6000)).toEqual([]); // half a minute of teaser
  });
});
