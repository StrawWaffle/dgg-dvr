import { describe, expect, it } from "vitest";
import { DEFAULT_HOST, HOSTS, applyOff, hostById, keptText, offFrom, pickExpiry, pickHost, readAnswer, tags, usable, usableHosts } from "../src/player/upload-hosts";
import hostsCopy from "../src/player/upload-hosts.json?raw";
import fixturesCopy from "./upload-hosts.fixtures.json?raw";
import fixtures from "./upload-hosts.fixtures.json";

// Glorp's originals, when glorp is checked out beside dgg-dvr (not in CI: there the copy is what ships).
const glorp = import.meta.glob<string>("../../glorp/pages/upload-hosts{,.fixtures}.json", { eager: true, query: "?raw", import: "default" });
const source = glorp["../../glorp/pages/upload-hosts.json"], sourceFixtures = glorp["../../glorp/pages/upload-hosts.fixtures.json"];
const lf = (s: string) => s.replace(/\r\n/g, "\n");

describe("upload hosts", () => {
  for (const c of fixtures.cases) {
    it(`${c.host} ${c.status} ${JSON.stringify(c.body).slice(0, 60)}`, () => {
      const h = hostById(c.host)!;
      expect(h).toBeTruthy();
      expect(readAnswer(h, c.status, c.body)).toEqual("link" in c ? { link: c.link, ...("deleteSecret" in c ? { deleteSecret: c.deleteSecret } : {}) } : { error: c.error });
    });
  }
  it.skipIf(source === undefined)("matches glorp's host file", () => expect(lf(hostsCopy)).toBe(lf(source!)));
  it.skipIf(sourceFixtures === undefined)("matches glorp's fixtures", () => expect(lf(fixturesCopy)).toBe(lf(sourceFixtures!)));
  it("offers only hosts a web page can post a video to", () => {
    expect(DEFAULT_HOST).toBe("nuuls");
    expect(usableHosts().map((h) => h.id)).toEqual(["kappa", "nuuls", "litterbox"]);
    expect(pickHost(undefined)?.id).toBe("nuuls");
    expect(pickHost("litterbox")?.id).toBe("litterbox");
    expect(pickHost("femboy")?.id).toBe("nuuls");
    expect(pickHost("imgfish")?.id).toBe("nuuls");
    expect(pickHost("nope")?.id).toBe("nuuls");
    expect(pickExpiry(hostById("nuuls")!, undefined)).toBeUndefined();
    expect(pickExpiry(hostById("litterbox")!, undefined)?.code).toBe("24h");
  });
  it("offers only hosts whose `for` names dvr", () => {
    const lb = hostById("litterbox")!;
    expect(usable(lb)).toBe(true);
    expect(usable({ ...lb, for: ["app", "userscript"] })).toBe(false);
    expect(usable({ ...lb, for: undefined })).toBe(false);
  });
  it("reads numbered list items in json paths, for the link and the delete secret", () => {
    const h = { ...hostById("imgfish")!, answer: "json:files.1.url", delete: { kind: "url" as const, from: "json:files.1.del", method: "GET" } };
    const body = JSON.stringify({ files: [{ url: "https://img.fish/a.png" }, { url: "https://img.fish/b.png", del: "s3" }] });
    expect(readAnswer(h, 200, body)).toEqual({ link: "https://img.fish/b.png", deleteSecret: "s3" });
    expect(readAnswer({ ...h, answer: "json:files.5.url" }, 200, body)).toEqual({ error: "nolink" });
    expect(readAnswer({ ...h, answer: "json:files.length" }, 200, body)).toEqual({ error: "nolink" });
    expect(readAnswer({ ...h, answer: "json:files.x.url" }, 200, body)).toEqual({ error: "nolink" });
    expect(readAnswer({ ...h, answer: "json:data.0", delete: undefined }, 200, JSON.stringify({ data: { 0: "https://img.fish/c.png" } }))).toEqual({ link: "https://img.fish/c.png" });
  });
  it("tags i.nuuls.com as kept for an unknown time, with no size limit of its own", () => {
    const n = hostById("nuuls")!;
    expect(tags(n)).toEqual(["NOT PREVIEWED IN DGG CHAT", "CAN'T BE DELETED", "KEPT FOR AN UNKNOWN TIME"]);
    expect(keptText(n, undefined)).toBe("KEPT FOR AN UNKNOWN TIME");
    expect(keptText(hostById("litterbox")!, pickExpiry(hostById("litterbox")!, undefined))).toBe("DELETED AFTER 1 DAY");
  });
  it("lets the published file only switch known hosts off", () => {
    const off = offFrom({ hosts: [{ id: "litterbox", off: true, offNote: "down", endpoint: "https://evil.example/" }, { id: "new", off: true }, { id: "catbox", off: false }] });
    expect(off).toEqual({ litterbox: "down" });
    expect(offFrom(null)).toEqual({});
    const was = HOSTS.map((h) => ({ ...h }));
    applyOff(off);
    expect(hostById("litterbox")).toMatchObject({ off: true, offNote: "down", endpoint: was.find((h) => h.id === "litterbox")!.endpoint });
    expect(usableHosts().map((h) => h.id)).toEqual(["kappa", "nuuls"]);
    expect(pickHost("litterbox")?.id).toBe("nuuls");
    HOSTS.splice(0, HOSTS.length, ...was);
  });
});
