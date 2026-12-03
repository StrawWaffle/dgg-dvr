import { describe, expect, it } from "vitest";
import { BUCKETS, bucketOf, fromRow, type TapeRow } from "../src/lib/tapes";
import type { VodRecord } from "../src/lib/types";
import { BUCKETS as BUILD_BUCKETS, bucketOf as buildBucketOf, tapeFiles } from "../scripts/site-data.mjs";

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
});
