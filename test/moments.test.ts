import { describe, expect, it } from "vitest";
import { clipParam, parseClip } from "../src/lib/links";
import { hitBy, monthsOf, nukeAt, nukesIn, peaks, pollAt, tallyEmotes, ttsAt, ttsParts, usersOf, type PollRow, type Tally } from "../src/lib/moments";
import type { ChatMessage } from "../src/lib/types";

const say = (ts: number, nick: string, text: string, ...flairs: string[]): ChatMessage => ({ ts, n: 0, nick, text, flairs });
const bot = (ts: number, text: string) => say(ts, "Bot", text, "protected", "bot");

// 25 Jul 2024, as vyneer's logs have it.
const TA = [
  say(81, "someone", "!nuke ta"), // not a moderator
  say(81, "amod", "!nuke ta", "protected", "moderator"),
  bot(84, "Dropping the NUKE on 73 victims"),
  bot(89, "one\n       muted for 10m for using a recently nuked phrase (ta)."),
  bot(91, "two\n       muted for 10m for using a recently nuked phrase (ta)."),
  bot(92, "Muting three for 1m due to spam detection. Reason: Spamming similar phrases too much."),
  say(136, "bmod", "!aegis ta", "moderator"),
  bot(141, "Removing nuked phrases! Unmuting 160 users AngelThump"),
  say(142, "bmod", "!nuke /\\bta\\b/", "moderator"),
  bot(144, "Dropping the NUKE on 58 victims"),
  bot(145, "four\n       muted for 10m for using a recently nuked phrase (/\\bta\\b/i)."),
];

describe("nukes", () => {
  it("reads who dropped it, on what, and whom it caught", () => {
    const [a, b, ...more] = nukesIn(TA);
    expect(more).toEqual([]);
    expect(a).toEqual({ ts: 84, phrase: "ta", by: "amod", mega: false, victims: 73, caught: [89, 91], lifted: { ts: 141, users: 160 } });
    expect(b).toMatchObject({ phrase: "/\\bta\\b/", by: "bmod", victims: 58, caught: [145], lifted: null });
    expect([hitBy(a!, 84), hitBy(a!, 90), hitBy(a!, 200)]).toEqual([73, 74, 75]);
  });
  it("takes a mega nuke's length off its phrase", () => {
    const [n] = nukesIn([say(1, "D", "!meganuke 180d ApeHands", "admin"), bot(2, "Dropping the NUKE on 1 victims")]);
    expect(n).toMatchObject({ phrase: "ApeHands", mega: true });
  });
  it("takes the phrase from Bot when the command isn't there", () => {
    const [n] = nukesIn([bot(2, "Dropping the NUKE on 4 victims"), bot(5, "x\n       BANNED for 10m for using a recently MEGA NUKED phrase (sam).")]);
    expect(n).toMatchObject({ phrase: "sam", by: null, mega: true, caught: [5] });
  });
  it("shows from the drop, and again when it's called off", () => {
    const list = nukesIn(TA.slice(0, 8));
    expect([83, 84, 103, 104, 141, 150, 151].map((t) => !!nukeAt(list, t))).toEqual([false, true, true, false, true, true, false]);
  });
});

describe("emotes", () => {
  const isEmote = (w: string) => (["A", "B"].includes(w) ? w : null);
  const tally: Tally = new Map();
  const lines: ChatMessage[] = [];
  for (let k = 0; k < 40; k++) for (let i = 0; i < 8; i++) lines.push(say(k * 15, `n${i}`, "A A hi")); // always around
  for (let i = 0; i < 12; i++) lines.push(say(300, `n${i}`, "B"));
  tallyEmotes(tally, lines, isEmote);
  tallyEmotes(tally, lines.slice(0, 50), isEmote); // again: nothing changes
  it("counts people, not words", () => {
    expect(usersOf(tally, 20, ["A"])).toBe(8);
    expect(usersOf(tally, 20, ["A", "B"])).toBe(12);
    expect(usersOf(tally, 999, ["A"])).toBe(0);
  });
  it("puts a burst before an emote that's always there", () => {
    const p = peaks(tally, 5, 60);
    expect(p[0]).toMatchObject({ ts: 300, emote: "B", n: 12 });
    expect(p.filter((x) => x.emote === "A").length).toBeLessThanOrEqual(2);
    for (const a of p) for (const b of p) if (a !== b) expect(Math.abs(a.ts - b.ts)).toBeGreaterThanOrEqual(60);
  });
});

describe("polls", () => {
  const polls: PollRow[] = [[100, 30, "q", ["Yes", "No"], [3, 1], 0, "someone"]];
  it("runs, then shows its result", () => {
    expect(pollAt(polls, 99)).toBeNull();
    expect(pollAt(polls, 100)?.left).toBe(30);
    expect(pollAt(polls, 131)?.left).toBe(0);
    expect(pollAt(polls, 145)).toBeNull();
  });
  it("knows a stream's months", () => {
    expect(monthsOf(Date.UTC(2026, 11, 31, 22) / 1000, Date.UTC(2027, 0, 1, 4) / 1000)).toEqual(["2026-12", "2027-01"]);
    expect(monthsOf(Date.UTC(2026, 5, 3) / 1000, Date.UTC(2026, 5, 3, 9) / 1000)).toEqual(["2026-06"]);
  });
});

describe("a clip's link", () => {
  it("goes there and back", () => {
    expect(clipParam({ a: 3723, b: 3753.2 })).toBe("1h2m3s-1h2m34s");
    expect(parseClip("1h2m3s-1h2m34s")).toEqual({ a: 3723, b: 3754 });
  });
  it("refuses what isn't one", () => {
    for (const v of [null, "", "10s", "30s-10s", "5s-5s", "a-b", "1s-2s-3s"]) expect(parseClip(v)).toBeNull();
  });
});

describe("donations read out", () => {
  const list: [number, number, string, number, string, number][] = [[100, .8, "a", 500, "hi", 1], [110, 20, "b", 500, "long", 2], [125, 5, "c", 500, "cut in", 3]];
  it("shows the one being read, the shortest for 3 s", () => {
    expect([99, 100, 102.9, 103, 110, 124, 126, 130].map((t) => ttsAt(list, t)?.[2] ?? null)).toEqual([null, "a", "a", null, "b", "b", "c", null]);
  });
  it("tells voices and sounds from the words", () => {
    expect(ttsParts("[yoda] begun <silence> wars <3").map((p) => (p.tag ? `*${p.text}` : p.text))).toEqual(["*[yoda]", " begun ", "*<silence>", " wars <3"]);
  });
});
