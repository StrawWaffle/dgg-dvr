import { describe, expect, it } from "vitest";
import { MINUTES, clip, matchLines, moments, near, parseLines, postings, search, shardOf, tokens, verify, type SaidIndex } from "../src/lib/said";
import { parse, textMatcher, type Line } from "../src/lib/query";
import { vi } from "vitest";
import { MINUTES as BUILD_MINUTES, saidFiles, tokens as buildTokens } from "../scripts/said.mjs";

const vods = [
  { id: "old", start: 1000 },
  { id: "new", start: 2000 },
  { id: "none", start: 3000 }, // no transcript
];
const transcripts = new Map([
  ["old", "5\tWe talked about Ukraine today.\n70\tUkraine again, and the nuance.\n3700\tAn hour in: NUANCE."],
  ["new", "0\tDon't say Ukraine.\n130\tSomething else entirely."],
]);

function build() {
  const files: Map<string, string> = saidFiles(vods, transcripts);
  const ix: SaidIndex = JSON.parse(files.get("data/said/index.json")!);
  const lookup = (w: string) => postings(files.get(`data/said/i/${shardOf(ix.shards, w)}.txt`)!, w);
  return { files, ix, lookup };
}

describe("transcript search", () => {
  it("splits words the same way at build and in the page", () => {
    expect(BUILD_MINUTES).toBe(MINUTES);
    for (const s of ["Don't say Ukraine.", "Café Résumé 2026", "it’s", "a—b", ""]) expect(tokens(s)).toEqual(buildTokens(s));
    expect(tokens("Don’t STOP-believing 9/11")).toEqual(["dont", "stop", "believing", "9", "11"]);
  });

  it("lists streams newest first, with their hours", () => {
    const { ix } = build();
    expect(ix.streams.map((s) => [s[0], s[1]])).toEqual([["new", 1], ["old", 2]]);
  });

  it("finds each word's minutes in each stream", () => {
    const { lookup } = build();
    // "new" is stream 0, "old" stream 1
    expect(lookup("ukraine")).toEqual([0, MINUTES + 0, MINUTES + 1]);
    expect(lookup("nuance")).toEqual([MINUTES + 1, MINUTES + 61]);
    expect(lookup("dont")).toEqual([0]);
    expect(lookup("never")).toEqual([]);
  });

  it("keeps the transcript by the hour", () => {
    const { files } = build();
    expect(parseLines(files.get("data/said/t/old/1.txt")!)).toEqual([{ t: 3700, text: "An hour in: NUANCE." }]);
    expect(files.has("data/said/t/none/0.txt")).toBe(false);
  });

  it("lists the streams with a transcript, without their words, for the player", () => {
    const { files, ix } = build();
    const list = JSON.parse(files.get("data/said/streams.json")!);
    expect(list.v).toBe(ix.v);
    expect(list.streams).toEqual(ix.streams.map((s) => s.slice(0, 3)));
    expect(files.get("data/said/streams.json")).not.toMatch(/nuance/i);
  });

  it("matches words said within a minute of the rarer one's", () => {
    const { ix, lookup } = build();
    const keys = near([lookup("ukraine"), lookup("nuance")]);
    expect(keys).toEqual([MINUTES + 1]); // not hour 1's "nuance": no "ukraine" near it
    expect(moments(keys, ix.streams)).toEqual([{ id: "old", minute: 1, minutes: 1 }]);
    expect(moments([2, 3, 4, MINUTES + 9], ix.streams)).toEqual([{ id: "new", minute: 2, minutes: 3 }, { id: "old", minute: 9, minutes: 1 }]);
    expect(near([lookup("ukraine"), lookup("never")])).toEqual([]);
  });

  it("finds a word's shard among many", () => {
    const shards = ["a", "dog", "m", "zebra"];
    expect(shardOf(shards, "aardvark")).toBe(0);
    expect(shardOf(shards, "dog")).toBe(1);
    expect(shardOf(shards, "dogs")).toBe(1);
    expect(shardOf(shards, "zz")).toBe(3);
  });

  it("finds lines in a stream the way the index does, two minutes apart at most", () => {
    const lines = parseLines("0\tUkraine first\n30\tthen nuance\n200\tnuance alone\n400\tukrainian things nuance");
    expect(matchLines(lines, parse("ukraine nuance"), 60)).toEqual([0]);
    expect(matchLines(lines, parse("nuance"), 60)).toEqual([1, 2, 3]);
    expect(matchLines(lines, parse("nuance ukrain", true), 60)).toEqual([0, 3]); // the last word half typed: a prefix
    expect(matchLines(lines, parse("nuance ukrain "), 60)).toEqual([]); // a space after it: a whole word
  });

  it("cuts context at a word", () => {
    expect(clip("one two three four", 9, false)).toBe("one two…");
    expect(clip("one two three four", 9, true)).toBe("…four");
    expect(clip("short", 9, true)).toBe("short");
  });

  it("indexes Kick recordings and embeds with their category and details, by start", () => {
    const tapes = {
      "kick-abc": { cat: "dk", channel: "destiny", title: "Kick copy", start: 2500, end: 2600, src: "https://stream.kick.com/x/abc/media/hls/master.m3u8", exp: 9e9 },
      "kick-nope": { cat: "ek", channel: "xqc", title: "no text", start: 9000, end: 9100 },
    };
    const files: Map<string, string> = saidFiles(vods, new Map([...transcripts, ["kick-abc", "10\tUkraine from Kick"]]), tapes);
    const ix: SaidIndex = JSON.parse(files.get("data/said/index.json")!);
    expect(ix.streams.map((x) => [x[0], x[3]])).toEqual([["kick-abc", "dk"], ["new", "dy"], ["old", "dy"]]);
    expect(ix.tapes!["kick-abc"]).toEqual({ ch: "destiny", title: "Kick copy", start: 2500, end: 2600, src: tapes["kick-abc"].src, exp: 9e9 });
    expect(ix.tapes!["kick-nope"]).toBeUndefined(); // no transcript, not indexed
    expect(postings(files.get(`data/said/i/${shardOf(ix.shards, "ukraine")}.txt`)!, "ukraine")[0]).toBe(0); // the Kick copy is stream 0
  });

  it("has the lines of a video cut from streams for the player, and leaves it out of the search", () => {
    const files: Map<string, string> = saidFiles(vods, transcripts, {}, new Map([["cut", "3\tUkraine, cut down.\n3601\tMore."]]));
    expect(files.get("data/said/t/cut/1.txt")).toBe("3601\tMore.");
    expect(JSON.parse(files.get("data/said/streams.json")!).streams.map((s: unknown[]) => s.slice(0, 2))).toEqual([["new", 1], ["old", 2], ["cut", 2]]);
    for (const dir of ["", "all/"]) {
      const ix: SaidIndex = JSON.parse(files.get(`data/said/${dir}index.json`)!);
      expect(ix.streams.map((s) => s[0])).toEqual(["new", "old"]);
      expect(postings(files.get(`data/said/${dir}i/${shardOf(ix.shards, "ukraine")}.txt`)!, "ukraine")).toEqual([0, MINUTES, MINUTES + 1]);
    }
  });

  it("keeps the embedded channels out of the index for search access; admins' all/ has every stream", () => {
    const tapes = {
      "kick-dd": { cat: "dk", channel: "destiny", title: "Kick copy", start: 2500, end: 2600 },
      "kick-ae": { cat: "ae", channel: "anythingelse", title: "Show", start: 2700, end: 2800 },
      "kick-xq": { cat: "ek", channel: "xqc", title: "Embed", start: 2900, end: 3000 },
    };
    const text = new Map([...transcripts, ["kick-dd", "10\tdestiny says zebra"], ["kick-ae", "10\tshow says zebra"], ["kick-xq", "10\tembed says zebra"]]);
    const files: Map<string, string> = saidFiles(vods, text, tapes);
    const mine: SaidIndex = JSON.parse(files.get("data/said/index.json")!);
    const all: SaidIndex = JSON.parse(files.get("data/said/all/index.json")!);
    expect(mine.streams.map((x) => x[0])).toEqual(["kick-dd", "new", "old"]);
    expect(all.streams.map((x) => x[0])).toEqual(["kick-xq", "kick-ae", "kick-dd", "new", "old"]);
    expect(Object.keys(mine.tapes!)).toEqual(["kick-dd"]);
    const hits = (ix: SaidIndex, dir: string) => postings(files.get(`${dir}i/${shardOf(ix.shards, "zebra")}.txt`)!, "zebra")
      .map((k) => ix.streams[Math.floor(k / BUILD_MINUTES)]![0]);
    expect(hits(mine, "data/said/")).toEqual(["kick-dd"]);
    expect(hits(all, "data/said/all/")).toEqual(["kick-xq", "kick-ae", "kick-dd"]);
    // One copy of each stream's lines, read by both.
    expect(files.has("data/said/t/kick-xq/0.txt")).toBe(true);
    expect([...files.keys()].some((k) => k.startsWith("data/said/all/t/"))).toBe(false);
  });
});

describe("search syntax, as Filmot's", () => {
  const lines = parseLines([
    "0\tthe flat earth is a theory",
    "10\tyou know observed beta decay happens",
    "20\tvaccine trials show efficacy",
    "30\tthe earth is flat they said",
    "600\tblack holes have an event horizon",
    "1200\tradiation from the microwave",
    "1250\tthen some other words came along here",
    "1300\tradiation alone here",
  ].join("\n"));
  const at = (q: string) => matchLines(lines, parse(q), 60).map((i) => lines[i]!.t);

  it("parses phrases, groups, operators and dates", () => {
    const q = parse('"flat earth" (round | globe) -debate carpet* NEAR/5 rug from:2025-06 to:2025');
    expect(q.pos).toEqual({ k: "and", xs: [
      { k: "phrase", ws: ["flat", "earth"], slop: 0 },
      { k: "or", xs: [{ k: "word", w: "round", prefix: false }, { k: "word", w: "globe", prefix: false }] },
      { k: "near", a: { k: "word", w: "carpet", prefix: true }, b: { k: "word", w: "rug", prefix: false }, n: 5, not: false },
    ] });
    expect(q.neg).toEqual([{ k: "word", w: "debate", prefix: false }]);
    expect([q.from, q.to]).toEqual([Date.UTC(2025, 5, 1) / 1000, Date.UTC(2026, 0, 1) / 1000]);
    expect(q.plain).toBe(false);
    expect(parse("flat earth").plain).toBe(true);
    expect(parse("from:soon").errors.length).toBe(1);
    expect(parse('"observed * decay"').pos).toEqual({ k: "phrase", ws: ["observed", null, "decay"], slop: 0 });
    expect(parse("9/11 truth").pos).toEqual({ k: "and", xs: [{ k: "phrase", ws: ["9", "11"], slop: 0 }, { k: "word", w: "truth", prefix: false }] });
  });

  it("finds a handle said aloud, and a spoken form typed in quotes as the handle", () => {
    const said: Line[] = [
      { t: 0, text: "Forethought was on earlier." },
      { t: 100, text: "nothing here" },
      { t: 200, text: "4THOT said that" },
      { t: 300, text: "bad empanada again" },
      { t: 400, text: "BadEmpanada wrote it" },
    ];
    const at = (q: string) => matchLines(said, parse(q), 60).map((i) => said[i]!.t);
    expect(at("4thot")).toEqual([0, 200]);
    expect(at("badempanada")).toEqual([300, 400]);
    expect(at('"bad empanada"')).toEqual([300, 400]);
    expect(at("forethought")).toEqual([0]); // a plain word stays itself
    expect(parse("4thot").plain).toBe(true); // titles still match it as typed
    expect(at("-4thot nothing")).toEqual([]); // excluding a handle excludes it said aloud too
  });

  it("matches an exact phrase only in its order", () => {
    expect(at('"flat earth"')).toEqual([0]);
    expect(at("flat earth")).toEqual([0]); // the words near each other: both lines are one moment
    expect(at('"earth is flat"')).toEqual([30]);
    expect(at('"earth flat"')).toEqual([]);
    expect(at('"the flat earth is"')).toEqual([0]); // common words count inside a phrase
  });

  it("matches across lines, wildcards and slop", () => {
    expect(at('"theory you know"')).toEqual([0]); // a phrase can run from one line into the next
    expect(at('"observed * decay"')).toEqual([10]);
    expect(at('"observed decay"')).toEqual([]);
    expect(at('"efficacy vaccine"~3')).toEqual([20]);
    expect(at('"efficacy vaccine"~1')).toEqual([]);
  });

  it("does OR, NEAR, NOTNEAR, prefixes and exclusions", () => {
    expect(at("holes | microwave")).toEqual([600, 1200]);
    expect(at('"black holes" NEAR/3 horizon')).toEqual([600]);
    expect(at('"black holes" NEAR/1 horizon')).toEqual([]);
    expect(at("radiation NOTNEAR/3 microwave")).toEqual([1300]);
    expect(at("horiz*")).toEqual([600]);
    expect(at("earth -microwave")).toEqual([]); // the recording says it somewhere
    expect(at("earth -debate")).toEqual([0]);
  });

  it("tests chapters and titles the same way, and plainly when there's no syntax", () => {
    expect(textmatch("flat ear", "the flat earth debate")).toBe(true); // half typed still matches
    expect(textmatch('"earth flat"', "the flat earth debate")).toBe(false);
    expect(textmatch("debate -flat", "the flat earth debate")).toBe(false);
    expect(textmatch("round | flat", "the flat earth debate")).toBe(true);
  });
  const textmatch = (q: string, t: string) => textMatcher(q)(t);

  it("finds phrases over the index, then checks them in the text", async () => {
    const vods = [{ id: "a", start: Date.UTC(2025, 0, 2) / 1000 }, { id: "b", start: Date.UTC(2024, 0, 2) / 1000 }];
    const files: Map<string, string> = saidFiles(vods, new Map([
      ["a", "0\tthe earth is flat\n100\tflat earth again"],
      ["b", "0\tflat earth here\n50\tmicrowave"],
    ]));
    vi.stubGlobal("fetch", async (url: string) => {
      const f = files.get(url.replace(/\?.*/, ""));
      return { ok: !!f, status: f ? 200 : 404, text: async () => f, json: async () => JSON.parse(f!) };
    });
    const r = await search('"flat earth"');
    expect(r.check).toBe(true);
    expect(r.moments.map((m) => [m.id, m.minute])).toEqual([["a", 0], ["b", 0]]); // the index: both words in minutes 0 and 1 of "a", one moment
    expect((await verify(r, "a")).map((m) => m.t)).toEqual([100]);
    const dated = await search('"flat earth" to:2024');
    expect(dated.moments.map((m) => m.id)).toEqual(["b"]);
    const out = await search("earth -microwave");
    expect(out.moments.map((m) => m.id)).toEqual(["a"]);
    vi.unstubAllGlobals();
  });
});

describe("read-along", () => {
  it("finds the line playing", async () => {
    const { lineAt } = await import("../src/lib/said");
    const lines = [{ t: 0 }, { t: 10 }, { t: 20 }];
    expect(lineAt(lines, -5)).toBe(-1);
    expect(lineAt([{ t: 5 }], 0)).toBe(-1);
    expect(lineAt(lines, 0)).toBe(0);
    expect(lineAt(lines, 9.4)).toBe(0);
    expect(lineAt(lines, 19.6)).toBe(2);
    expect(lineAt(lines, 999)).toBe(2);
  });
});
