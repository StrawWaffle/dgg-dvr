import { describe, expect, it } from "vitest";
import { linkTag, mentionedWords, spoilerParts, typedNames } from "../src/lib/chattext";

describe("chat text", () => {
  it("tags links the way destiny.gg's chat does", () => {
    expect(linkTag("nsfw https://x.example")).toBe("nsfw");
    expect(linkTag("NSFL and nsfw https://x.example")).toBe("nsfl");
    expect(linkTag("spoilers for the finale https://x.example")).toBe("spoilers");
    expect(linkTag("nsfwish https://x.example")).toBe("");
  });
  it("cuts ||spoilers|| out", () => {
    expect(spoilerParts("he dies ||at the end|| lol")).toEqual(["he dies ", "at the end", " lol"]);
    expect(spoilerParts("a || b")).toEqual(["a || b"]);
  });
  it("lists the names a message could mention, not its author's", () => {
    expect(mentionedWords("@Bob hi bob, ask Alice", "alice")).toEqual(["bob", "ask"]);
  });
  it("reads typed names", () => {
    expect(typedNames("@Bob, alice  x Carol!")).toEqual(["bob", "alice", "carol"]);
  });
});
