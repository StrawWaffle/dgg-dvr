import { describe, expect, it } from "vitest";
import { BUCKETS, bucketOf, fromRow, type TapeRow } from "../src/lib/tapes";
import { sheetRowUrl } from "../src/lib/links";
import type { VodRecord } from "../src/lib/types";
import { BUCKETS as BUILD_BUCKETS, boardOf, bucketOf as buildBucketOf, lwodRows, tapeFiles } from "../scripts/site-data.mjs";
import { boardFrame, type Board } from "../src/lib/boards";

import list from "../site/data/vods.json";

const vods = list as VodRecord[];

describe("the player's copy of the list", () => {
  it("puts each stream's chapters where the player looks for them", () => {
    expect(BUILD_BUCKETS).toBe(BUCKETS);
    for (const v of vods) expect(buildBucketOf(v.id)).toBe(bucketOf(v.id));
  });

  it("gives back every stream as it is in vods.json", () => {
    const files: Map<string, string> = tapeFiles(vods);
    const rows: TapeRow[] = JSON.parse(files.get("data/tapes.json")!);
    expect(rows.length).toBe(vods.length);
    rows.forEach((row, i) => {
      const v = fromRow(row);
      v.chapters = JSON.parse(files.get(`data/chapters/${bucketOf(v.id)}.json`)!)[v.id];
      expect(v).toEqual(vods[i]);
    });
  });

  it("adds the LWOD sheet row to chapters whose time matches, and only those", () => {
    const v = { ...vods[0]!, chapters: [[0, "AFK: Intro"], [60, "Chatting: hi"]] } as VodRecord;
    const files: Map<string, string> = tapeFiles([v], { [v.id]: [[60, "1abc-_X", "123", 45], [999, "1abc-_X", "123", 46]] });
    const got = JSON.parse(files.get(`data/chapters/${bucketOf(v.id)}.json`)!)[v.id];
    expect(got).toEqual([[0, "AFK: Intro"], [60, "Chatting: hi", "1abc-_X/123/45"]]);
    expect(sheetRowUrl(got[1][2])).toBe("https://docs.google.com/spreadsheets/d/1abc-_X/edit#gid=123&range=A45");
    expect(sheetRowUrl("nonsense")).toBeNull();
  });

  it("finds most chapters' rows in the repo's row files", async () => {
    const rows = await lwodRows("site/data/vods.json");
    const files: Map<string, string> = tapeFiles(vods, rows);
    let all = 0, linked = 0;
    for (const v of vods) for (const c of JSON.parse(files.get(`data/chapters/${bucketOf(v.id)}.json`)!)[v.id]) { all++; if (c[2]) linked++; }
    expect(linked / all).toBeGreaterThan(0.7);
  });
});

describe("YouTube storyboards", () => {
  const spec = "https://i.ytimg.com/sb/abcdefghijk/storyboard3_L$L/$N.jpg?sqp=xyz|48#27#100#10#10#0#default#rs$AAA|80#45#2240#10#10#10000#M$M#rs$BBB|160#90#2240#5#5#10000#M$M#rs$CCC|320#180#2240#3#3#10000#M$M#rs$DDD";
  it("picks the widest level up to 180 px", () => {
    expect(boardOf(spec)).toEqual(["https://i.ytimg.com/sb/abcdefghijk/storyboard3_L2/M$M.jpg?sqp=xyz&sigh=rs%24CCC", 160, 90, 2240, 5, 5, 10000]);
  });
  it("finds the tile for a second", () => {
    const b = boardOf(spec) as Board;
    expect(boardFrame(b, 0, 22400)).toEqual({ url: "https://i.ytimg.com/sb/abcdefghijk/storyboard3_L2/M0.jpg?sqp=xyz&sigh=rs%24CCC", x: 0, y: 0, w: 160, h: 90 });
    expect(boardFrame(b, 265, 22400)).toMatchObject({ url: expect.stringContaining("/M1.jpg"), x: 160, y: 0 }); // frame 26: sheet 1, tile 1
    expect(boardFrame(b, 1e9, 22400)!.url).toContain("/M89.jpg"); // the last frame
  });
});
