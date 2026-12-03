import { describe, expect, it } from "vitest";
import { kickId, kickPathStart, parseVideoLink } from "../src/lib/links";
import { fmt, linkTime, parseTime } from "../src/lib/time";

describe("links", () => {
  it("reads pasted YouTube links", () => {
    expect(parseVideoLink("https://youtu.be/tjbAO_t8B5U?t=90")).toEqual({ id: "tjbAO_t8B5U", t: "90" });
    expect(parseVideoLink("youtube.com/live/tjbAO_t8B5U")).toEqual({ id: "tjbAO_t8B5U", t: null });
    expect(parseVideoLink("https://example.com/watch?v=tjbAO_t8B5U")).toBeNull();
  });
  it("reads Kick's recording paths", () => {
    const u = "https://stream.kick.com/x/ivs/v1/1/a/2026/12/3/4/19/wHKKG6YLuIT8/media/hls/master.m3u8";
    expect(kickPathStart(u)).toBe(Date.UTC(2026, 11, 3, 4, 19) / 1000);
    expect(kickId(u)).toBe("kick-wHKKG6YLuIT8");
  });
  it("writes and reads times", () => {
    expect(linkTime(3700.9)).toBe("1h1m40s");
    expect(linkTime(0)).toBe("0s");
    expect(parseTime("1h1m40s")).toBe(3700);
    expect(parseTime("95")).toBe(95);
    expect(parseTime("abc")).toBeNull();
    expect(fmt(3723)).toBe("1:02:03");
    expect(fmt(430)).toBe("7:10");
  });
});
