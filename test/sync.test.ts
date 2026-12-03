// The same numbers as Glorp's DvrTest (mapsTimeAsTheSiteDoes), so the app and the site agree.
import { describe, expect, it } from "vitest";
import { fixAt, kickMap, videoAt, wallAt } from "../src/lib/sync";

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
});
