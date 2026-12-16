// The same numbers as Glorp's DvrTest (mapsTimeAsTheSiteDoes), so the app and the site agree.
import { describe, expect, it } from "vitest";
import { fixAt, gapsBefore, kickMap, videoAt, wallAt } from "../src/lib/sync";

const minecraft = { start: 1795999974, duration: 10834, fixes: [[1800, -2], [5400, -2], [9000, -1], [12600, -13]] as [number, number][] };

describe("time mapping", () => {
  it("smooths the fixes and joins them", () => {
    const expected: [number, number][] = [[0, -2], [1000, -2], [1800, -2], [3600, -2], [7000, -2], [9000, -2],
      [11000, -1.4444444444444444], [12600, -1], [20000, -1]];
    for (const [t, fix] of expected) expect(fixAt(minecraft.fixes, t)).toBeCloseTo(fix, 9);
    const spike: [number, number][] = [[1800, 5], [5400, -40], [9000, 6]];
    expect(fixAt(spike, 5400)).toBeCloseTo(5, 9);
    expect(fixAt(spike, 7200)).toBeCloseTo(5.5, 9);
    expect(fixAt([], 100)).toBe(0);
  });

  it("maps upload time to Kick's copy and back", () => {
    const time = kickMap(minecraft, minecraft.start - 37);
    expect(time.inner(0)).toBeCloseTo(35, 9);
    expect(time.inner(11000)).toBeCloseTo(11035.555555582047, 6);
    expect(time.inner(12600)).toBeCloseTo(12636, 9);
    for (const t of [0, 3600, 11000, 20000]) expect(Math.abs(time.outer(time.inner(t)) - t)).toBeLessThan(1e-3);
  });

  it("puts a message back where it was sent", () => {
    for (const delay of [0, 7, -3]) {
      for (const t of [0, 5000, 11000]) expect(Math.abs(videoAt(minecraft, delay, wallAt(minecraft, delay, t)) - t)).toBeLessThan(0.01);
    }
  });

  // 15 Dec: Kick saved the stream in two recordings, 78 s apart; the upload is them joined end to end.
  const split = { start: 1797366966, duration: 32972, fixes: [] as [number, number][], joins: [[24212, 78]] as [number, number][] };
  const parts = [{ start: 1797366966, end: 1797391178 }, { start: 1797391256, end: 1797400015 }];

  it("skips the gap where the upload joins Kick's recordings", () => {
    expect(gapsBefore(split.joins, 24211)).toBe(0);
    expect(gapsBefore(split.joins, 24212)).toBe(78);
    expect(wallAt(split, 0, 24211)).toBe(split.start + 24211);
    expect(wallAt(split, 0, 24212)).toBe(parts[1]!.start);
    for (const t of [0, 24000, 24212, 30000]) expect(videoAt(split, 0, wallAt(split, 0, t))).toBeCloseTo(t, 6);
    // A message sent in the gap shows at the join.
    expect(videoAt(split, 0, split.start + 24212 + 30)).toBe(24212);
    // No joins: as before.
    expect(videoAt({ ...minecraft, joins: [] }, 7, wallAt(minecraft, 7, 5000))).toBeCloseTo(videoAt(minecraft, 7, wallAt(minecraft, 7, 5000)), 9);
  });

  it("finds the part of Kick's copy an upload time is in", () => {
    const time = kickMap(split, parts);
    expect(time.parts).toBe(2);
    expect(time.at(100)).toEqual({ i: 0, k: 100 });
    expect(time.at(24211)).toEqual({ i: 0, k: 24211 });
    expect(time.at(24212)).toEqual({ i: 1, k: 0 });
    expect(time.at(30000)).toEqual({ i: 1, k: 30000 - 24212 });
    expect(time.outer(30000 - 24212, 1)).toBeCloseTo(30000, 6);
    expect(time.outer(500, 0)).toBeCloseTo(500, 6);
    // One recording, as before.
    expect(kickMap(minecraft, minecraft.start - 37).at(0)).toEqual({ i: 0, k: 35 });
  });
});
