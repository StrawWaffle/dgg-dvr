import { describe, expect, it } from "vitest";
import { MINUTES, clip, findLines, moments, near, parseLines, postings, shardOf, tokens, type SaidIndex } from "../src/lib/said";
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

  it("finds lines in a stream the way the index does, a minute apart at most", () => {
    const lines = parseLines("0\tUkraine first\n30\tthen nuance\n200\tnuance alone\n400\tukrainian things nuance");
    expect(findLines(lines, ["ukraine", "nuance"])).toEqual([0]);
    expect(findLines(lines, ["nuance"])).toEqual([1, 2, 3]);
    expect(findLines(lines, ["ukrain", "nuance"], 60, "ukrain")).toEqual([0, 3]);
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
});
