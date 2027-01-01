import { describe, expect, it } from "vitest";
import { complete, placeAt, tapeKey, tapeQuery, touched, type Look } from "../src/lib/rooms";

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
  it("finishes words", () => {
    const w = ["OMEGALUL", "OMG", "Mitch"];
    expect([complete("lol om", w, 0), complete("lol om", w, 1), complete("@mi", w, 0), complete("zz", w, 0), complete("", w, 0)]).toEqual(["lol OMG ", "lol OMEGALUL ", "@Mitch ", null, null]);
  });
});
