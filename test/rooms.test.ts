import { describe, expect, it } from "vitest";
import { about, keepUp, madeUpIn, placeAt, speedFor, tapeKey, tapeQuery, touched, type Look } from "../src/lib/rooms";

describe("watching together", () => {
  it("knows where the room is", () => {
    expect(placeAt({ at: 10, playing: true, rate: 2, ts: 1000 }, 4000)).toBe(16);
    expect(placeAt({ at: 10, playing: false, rate: 2, ts: 1000 }, 4000)).toBe(10);
  });
  it("tells tapes apart, not links", () => {
    expect(tapeKey("v=zd97MibJM_Q&t=5m")).toBe(tapeKey(tapeQuery("https://x/watch.html?t=1&v=zd97MibJM_Q&room=abc&clip=1s-2s")));
    expect(tapeQuery("https://x/watch.html?v=a&room=r&t=4&m=z")).toBe("v=a");
    expect(tapeKey("t=5")).toBe("");
    expect(tapeKey("kick=Pu0ehppzuFRb")).toBe(tapeKey("kick=" + encodeURIComponent("https://stream.kick.com/x/ivs/v1/1/a/2027/1/1/6/19/Pu0ehppzuFRb/media/hls/master.m3u8") + "&start=1"));
  });
  it("sees what a person did, not what a player does by itself", () => {
    const a: Look = { t: 100, w: 0, on: true, rate: 1 }, after = (o: Partial<Look>) => touched(a, { t: 100.25, w: 250, on: true, rate: 1, ...o });
    expect([after({}), after({ t: 100 }), after({ t: 101, w: 1000 })]).toEqual([false, false, false]); // plays, waits for data, a slow tab
    expect([after({ t: 110 }), after({ t: 90 }), after({ on: false }), after({ rate: 2 })]).toEqual([true, true, true, true]);
    expect(touched({ ...a, on: false }, { t: 130, w: 250, on: false, rate: 1 })).toBe(true); // moved while paused
  });
  it("whether chat plays is part of the tape, and the same tape either way", () => {
    expect(tapeQuery("https://x/watch.html?v=abc&t=5&nochat=1&start=9")).toBe("v=abc&start=9&nochat=1");
    expect(tapeKey("v=abc&nochat=1")).toBe(tapeKey("v=abc&start=9"));
  });
  it("makes up a small gap by speed, a big one with a jump", () => {
    expect([.5, 2, 5, 8.5, -1.5, -3].map((g) => keepUp(g, false))).toEqual([1, 1.25, 1.5, "jump", .75, "jump"]);
    expect([keepUp(.5, true), keepUp(.2, true), keepUp(-.5, true)]).toEqual([1.25, 1, .75]); // goes on until it's close
  });
  it("picks a speed the player has", () => {
    const yt = [.25, .5, .75, 1, 1.25, 1.5, 1.75, 2];
    expect([speedFor(yt, 1, 1.25), speedFor(yt, 1.5, 1.875), speedFor(yt, 2, 2.5), speedFor([1], 1, .75), speedFor(yt, 1, 1)]).toEqual([1.25, 1.75, null, null, 1]);
  });
  it("says how long it takes", () => {
    expect([madeUpIn(600, 1.5, 1), madeUpIn(600, 2, 0), madeUpIn(600, 1, 1)]).toEqual([1200, 300, Infinity]);
    expect([3, 42, 130, 2520, 3600, 3900].map(about)).toEqual(["3 S", "40 S", "2 MIN", "42 MIN", "1 H", "1 H 5 MIN"]);
  });
});
