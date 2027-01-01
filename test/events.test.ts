import { describe, expect, it } from "vitest";
import { amountStep, daysOf, dollars, isGuest, withEvents, type EventRow } from "../src/lib/events";
import { nukesIn } from "../src/lib/moments";
import type { ChatMessage } from "../src/lib/types";

const say = (ts: number, n: number, nick: string, text: string): ChatMessage => ({ ts, n, nick, text, flairs: [] });
describe("events among chat", () => {
  const rows: EventRow[] = [
    [5, "death", "a", ["flair1"], "yumped too hard"], [6, "donation", "b", [], "hi", 500, "42-ab"], [6, "donation", "b", [], "hi", 500, "../x"],
    [7, "ban", "Bot", ["bot"], "c"], [8, "pin", "mod", [], "read this"], [9, "pin", "mod", [], "lost one"], [99, "death", "z", [], "later"], [7, "new-kind", "q", [], "?"],
  ];
  const got = withEvents([say(5, 0, "x", "hello"), say(8, 0, "mod", "read this"), say(8, 1, "y", "ok")], rows, 0, 50);
  it("puts each in its place", () => {
    expect(got.map((m) => m.event?.kind ?? (m.pinned ? "pinned" : m.text))).toEqual(["hello", "death", "donation", "donation", "ban", "pinned", "ok", "pinned"]);
    expect(got[4]!.text).toBe("c banned by Bot.");
  });
  it("takes only a plain recording name", () => {
    expect(got.slice(2, 4).map((m) => m.event)).toEqual([{ kind: "donation", cents: 500, clip: "42-ab" }, { kind: "donation", cents: 500, clip: "" }]);
  });
  it("words mutes as chat does", () => {
    const m = withEvents([], [[1, "mute", "Bot", [], "x"], [2, "unmute", "System", [], "x"], [3, "unmute", "amod", [], "x"], [4, "unban", "amod", [], "x"], [5, "sub", "s", [], "", 1, 7]], 0, 9);
    expect(m.map((l) => l.text)).toEqual(["x muted by Bot.", "x has been unmuted.", "x unmuted by amod.", "x unbanned by amod.", ""]);
    expect(m[4]!.event).toEqual({ kind: "sub", tier: 1, streak: 7 });
  });
  it("knows a guest", () => {
    const [g, d] = withEvents([], [[1, "donation", "Destiny", [], "", 500, "1-a", 1], [2, "donation", "Destiny", [], "", 500, "1-b"]], 0, 9);
    expect([isGuest(g!), isGuest(d!)]).toEqual([true, false]);
  });
  it("is no nuke", () => {
    expect(nukesIn([{ ...say(1, 0, "Bot", "Dropping the NUKE on 5 victims"), event: { kind: "ban", who: "x" } }])).toEqual([]);
  });
  it("counts days and money", () => {
    expect(daysOf(Date.UTC(2026, 11, 30, 23) / 1000, Date.UTC(2026, 11, 31, 1) / 1000)).toEqual(["2026-12-30", "2026-12-31"]);
    expect(daysOf(Date.UTC(2026, 11, 30, 23) / 1000, Date.UTC(2026, 11, 31) / 1000)).toEqual(["2026-12-30"]);
    expect([dollars(500), amountStep(499), amountStep(500), amountStep(99999)]).toEqual(["$5.00", 0, 5, 100]);
  });
});
