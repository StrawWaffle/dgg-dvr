import { describe, expect, it } from "vitest";
import { destinyShowAt, kickShow, showById, youtubeShow } from "../src/lib/shows";
import type { VodRecord } from "../src/lib/types";

const vod = (title: string, chapters: [number, string][]): VodRecord =>
  ({ id: "x", title, date: "", start: 0, duration: 30000, source: "chat", fixes: [], chapters });

describe("community shows", () => {
  const bw = showById("bluewave")!;

  it("counts imreallyimportant's streams as The Blue Wave only by their titles", () => {
    expect(kickShow("imreallyimportant", "THE BLUE WAVE PODCAST @ 6 PM EST")).toBe(bw);
    expect(kickShow("ImReallyImportant", "THE BLUE WAVE @ 6 PM EST")).toBe(bw);
    expect(kickShow("imreallyimportant", "NVIDIA CEO JENSEN HUANG TESTIFIES IN THE SENATE | NO BLUE WAVE TONIGHT")).toBeNull();
    expect(kickShow("imreallyimportant", "SUNDAY SHOWS")).toBeNull();
    expect(kickShow("anythingelse", "whatever")).toBe(showById("anythingelse"));
    expect(kickShow("gemzar", "THE BLUE WAVE")).toBeNull();
  });

  it("finds the show on Destiny's streams by chapter, then by title", () => {
    expect(destinyShowAt(bw, vod("2026-12-05 destiny bing chilling! streamin' and memein'", [[0, "Chatting: hi"], [16050, "Convo w/: The Blue Wave - EP 4"]]))).toBe(16050);
    expect(destinyShowAt(bw, vod("2026-11-12 destiny Chattin' with Noahpinion | The Blue Wave @ 1800 ET",
      [[14850, "Tech Support: The Blue Wave @ 1800 ET"], [16048, "Other: [real start of EP1] The Blue Wave @ 1800 ET"]]))).toBe(16048);
    expect(destinyShowAt(bw, vod("2026-09-26 destiny First Episode of The Blue Wave, live in Ohio!", [[0, "Tech Support: 2 hours were not enough"],
      [541, "Other: First Episode of the Blue Wave (expectations/introduction)"]]))).toBe(541);
    expect(destinyShowAt(bw, vod("2026-11-03 destiny", [[0, "Tech Support: Blue Wave IRL (Destiny / Moot / IRI) [mod link about the schedule]"]]))).toBe(0);
    expect(destinyShowAt(bw, vod("2026-10-31 destiny The Blue Wave | Live in San Antonio", [[0, "Chatting: hi"]]))).toBe(0);
    // Talked about, not on.
    expect(destinyShowAt(bw, vod("2026-11-11 destiny", [[4499, "Chatting: BLUE WAVE podcast tomorrow FeelsStrongMan"],
      [7530, "Chatting: preparing for The Blue Wave"], [8020, "Watching: ShoeOnHead copes about the blue wave"]]))).toBeNull();
  });

  it("names chat's YouTube embeds of a show", () => {
    expect(youtubeShow("The Lesser Evil")).toBe(showById("lesserevil"));
    expect(youtubeShow("Bloomberg Television")).toBeNull();
  });
});
