import { describe, expect, it } from "vitest";
import { expandAt, kickId, kickPathStart, parseKickPage, parseVideoLink, shortLink } from "../src/lib/links";
import { fmt, linkTime, parseTime } from "../src/lib/time";

describe("links", () => {
  it("reads pasted YouTube links", () => {
    expect(parseVideoLink("https://youtu.be/tjbAO_t8B5U?t=90")).toEqual({ id: "tjbAO_t8B5U", t: "90" });
    expect(parseVideoLink("youtube.com/live/tjbAO_t8B5U")).toEqual({ id: "tjbAO_t8B5U", t: null });
    expect(parseVideoLink("https://example.com/watch?v=tjbAO_t8B5U")).toBeNull();
  });
  it("reads a Kick VOD's page", () => {
    const id = "01a2cdc2-7920-7bba-9d4e-30e0e7404f60";
    expect(parseKickPage(`https://kick.com/Some_One/videos/${id}?t=90`)).toEqual({ channel: "some_one", id, t: 90 });
    for (const bad of ["https://kick.com/destiny", `https://kick.com.evil.example/a/videos/${id}`, "https://kick.com/a/videos/1"]) expect(parseKickPage(bad)).toBeNull();
  });
  it("reads Kick's recording paths", () => {
    const u = "https://stream.kick.com/x/ivs/v1/1/a/2026/12/3/4/19/wHKKG6YLuIT8/media/hls/master.m3u8";
    expect(kickPathStart(u)).toBe(Date.UTC(2026, 11, 3, 4, 19) / 1000);
    expect(kickId(u)).toBe("kick-wHKKG6YLuIT8");
  });
  it("shortens an address, and reads it back", () => {
    const B = "https://strawwaffle.dev/dgg-dvr/watch.html?", S = "https://strawwaffle.dev";
    for (const [q, short, back] of [
      ["v=zd97MibJM_Q&t=55m33s", "/v/zd97MibJM_Q/55m33s", "v=zd97MibJM_Q&t=55m33s"],
      ["v=zd97MibJM_Q&t=0s", "/v/zd97MibJM_Q", "v=zd97MibJM_Q"],
      ["v=zd97MibJM_Q&clip=1h0m0s-1h0m30s", "/v/zd97MibJM_Q/1h0m0s-1h0m30s", "v=zd97MibJM_Q&clip=1h0m0s-1h0m30s"],
      ["v=zd97MibJM_Q&t=5m1s&m=1798670412-Some_One", "/v/zd97MibJM_Q/m1798670412-Some_One", "v=zd97MibJM_Q&m=1798670412-Some_One"],
      ["kick=Pu0ehppzuFRb&t=1h2m3s", "/k/Pu0ehppzuFRb/1h2m3s", "kick=Pu0ehppzuFRb&t=1h2m3s"],
    ] as const) {
      expect(shortLink(B + q)).toBe(S + short);
      const [, kind, id, where] = short.split("/"); // what the web server does with it
      expect(expandAt(new URLSearchParams(`${kind === "v" ? "v" : "kick"}=${id}${where ? `&at=${where}` : ""}`)).toString()).toBe(back);
    }
  });
  it("leaves alone what a short link can't say", () => {
    for (const q of ["v=zd97MibJM_Q&t=1s&start=1798670412", "kick=https%3A%2F%2Fstream.kick.com%2Fx.m3u8&t=1s", "chat=1721871000&len=3600&t=1s", "v=zd97MibJM_Q&live=1"]) expect(shortLink("https://x.y/w?" + q)).toBe("https://x.y/w?" + q);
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
