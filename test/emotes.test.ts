import { describe, expect, it } from "vitest";
import { EmoteHistory } from "../src/lib/emotes";

const history = new EmoteHistory(
  { files: { "emotes/emotes.css": [{ from: "2024-01-01T00:00:00Z", file: "files/b.css" }, { from: "2023-01-01T00:00:00Z", file: "files/a.css" }] } },
  { PEPE: [["2023-01-01T00:00:00Z", null]], OLD: [["2023-01-01T00:00:00Z", "2024-01-01T00:00:00Z"]], PEPEW: [["2024-06-01T00:00:00Z", null]] },
);
const at = (iso: string) => Date.parse(iso) / 1000;

describe("emotes as they were", () => {
  it("knows a word only while it was an emote", () => {
    expect(history.emoteAt("OLD", at("2023-06-01T00:00:00Z"))).toBe("OLD");
    expect(history.emoteAt("OLD", at("2024-06-01T00:00:00Z"))).toBeNull();
    expect(history.emoteAt("PEPEW", at("2024-01-01T00:00:00Z"))).toBeNull();
    expect(history.emoteAt("PEPEW", at("2025-01-01T00:00:00Z"))).toBe("PEPEW");
  });
  it("reads modifiers and the longest name", () => {
    expect(history.emoteAt("PEPE:wide:rustle", at("2025-01-01T00:00:00Z"))).toBe("PEPE");
    expect(history.emoteAt("PEPEW:wide", at("2025-01-01T00:00:00Z"))).toBe("PEPEW");
    expect(history.emoteAt("PEPEs", at("2025-01-01T00:00:00Z"))).toBeNull();
  });
  it("reads lines from before the history as of its start", () => {
    expect(history.emoteAt("OLD", at("2020-01-01T00:00:00Z"))).toBe("OLD");
  });
  it("picks the file in force, and the span it holds", () => {
    expect(history.inForce("emotes/emotes.css", at("2023-06-01T00:00:00Z"))?.file).toBe("files/a.css");
    expect(history.inForce("emotes/emotes.css", at("2020-06-01T00:00:00Z"))?.file).toBe("files/a.css");
    expect(history.inForce("emotes/emotes.css", at("2025-06-01T00:00:00Z"))?.file).toBe("files/b.css");
    expect(history.span(["emotes/emotes.css"], at("2023-06-01T00:00:00Z"))).toEqual([at("2023-01-01T00:00:00Z"), at("2024-01-01T00:00:00Z")]);
  });
});
