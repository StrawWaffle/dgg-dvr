import { describe, expect, it } from "vitest";
import { says, Sent, Suggest } from "../src/lib/chatwords";

const names = (s: Suggest) => s.results.map((w) => w.text);
function chat() {
  const s = new Suggest();
  for (const e of ["OMEGALUL", "OMG", "ODAWG", "LULW"]) s.add(e, true);
  s.people(["Omni", "other_guy", "Bob 2"], 10);
  return s;
}
describe("suggestions as destiny.gg's chat makes them", () => {
  it("emotes first, then people, by the letters typed", () => {
    const s = chat();
    s.search("lol o", 5);
    expect(names(s)).toEqual(["ODAWG", "OMEGALUL", "OMG", "Omni", "other_guy"]);
    s.search("lol om", 6);
    expect(names(s)).toEqual(["OMEGALUL", "OMG", "Omni"]);
    s.search("lol ", 4);
    expect(s.open).toBe(false);
  });
  it("Tab goes round, and puts the word in with a space", () => {
    const s = chat();
    s.search("lol om there", 6);
    expect([s.next(), s.next(), s.next(), s.next()]).toEqual([
      { text: "lol OMEGALUL there", caret: 13 }, { text: "lol OMG there", caret: 8 }, { text: "lol Omni there", caret: 9 }, { text: "lol OMEGALUL there", caret: 13 }]);
    s.search("om", 2);
    expect(s.next()).toEqual({ text: "OMEGALUL ", caret: 9 });
  });
  it("@, > and Shift are for people", () => {
    const s = chat();
    s.search("@o", 2);
    expect([names(s), s.next()]).toEqual([["Omni", "other_guy"], { text: "@Omni ", caret: 6 }]);
    s.search(">b", 2);
    expect(s.next()!.text).toBe(">Bob 2 ");
    s.search("o", 1); s.shift(true);
    expect(names(s)).toEqual(["Omni", "other_guy"]);
  });
  it("who talked last and what was picked last come first", () => {
    const s = chat();
    s.add("other_guy", false, 20);
    s.search("o", 1, { shift: true });
    expect(names(s)).toEqual(["other_guy", "Omni"]);
    s.search("om", 2); s.next(); s.next(); s.keep(50);
    s.search("o", 1);
    expect(names(s)[0]).toBe("OMG");
  });
  it("an exact word is picked as it's typed, so Tab goes on to the next", () => {
    const s = chat();
    s.add("OMGs", true);
    s.search("OMG", 3, { typed: true });
    expect([s.picked, s.next()!.text]).toEqual([0, "OMGs "]);
  });
  it("Tab on nothing: who said your name", () => {
    const s = chat();
    s.callersAt("", 0);
    expect(s.open).toBe(false);
    s.calledBy("Omni"); s.calledBy("other_guy"); s.calledBy("Omni");
    s.callersAt("hey ", 4);
    expect([names(s), s.next()!.text]).toEqual([["Omni", "other_guy"], "hey Omni "]);
  });
  it("forgets people who left, never an emote of the same name", () => {
    const s = chat();
    s.people(["LULW", "Omni"], 30);
    s.people([], 40);
    s.search("o", 1); expect(names(s)).not.toContain("Omni");
    s.search("l", 1); expect(s.results).toEqual([{ text: "LULW", emote: true, weight: 1 }]);
  });
});
describe("writing", () => {
  it("up and down go through what was sent", () => {
    const h = new Sent(["a"]);
    h.add("b"); h.add("b");
    expect([h.down(), h.up("typing"), h.up(""), h.up(""), h.down(), h.down(), h.down()]).toEqual([null, "b", "a", "a", "b", "typing", null]);
  });
  it("a name is a word of its own", () => {
    expect([says("hi straw!", "Straw"), says("strawberry", "Straw"), says("@Bob 2: no", "Bob 2"), says("(a-b)", "a-b"), says("éstraw", "Straw")]).toEqual([true, false, true, true, false]);
  });
});
