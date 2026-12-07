import { afterEach, describe, expect, it, vi } from "vitest";
import { CHECK_MS, UploadError, checkSaved, hostById, upload } from "../src/player/upload-hosts";

const lb = hostById("litterbox")!;
const LINK = "https://litter.catbox.moe/q9w8e7.mp4";

/** A fetch that answers the check with [status] and [length] (null: no Content-Length), recording each request. */
function head(status: number, length: string | null, seen: [string, RequestInit | undefined][] = []) {
  const get = (async (url: string, init?: RequestInit) => {
    seen.push([url, init]);
    return new Response(null, { status, headers: length === null ? {} : { "content-length": length } });
  }) as unknown as typeof fetch;
  return { get, seen };
}
const run = (get: typeof fetch, sent = 1000, ms = CHECK_MS) => {
  const log: string[] = [];
  return checkSaved(lb, LINK, sent, undefined, get, ms, (t) => log.push(t)).then(() => ({ ok: true, log }), (e: UploadError) => ({ ok: false, e, log }));
};

describe("checking what the host kept", () => {
  it("an empty copy fails the upload, with one GET and no cookies", async () => {
    const { get, seen } = head(200, "0");
    const r = await run(get);
    expect(r.ok).toBe(false);
    expect((r as { e: UploadError }).e.kind).toBe("empty");
    expect((r as { e: UploadError }).e.message).toBe("Litterbox saved an empty copy");
    expect(seen).toHaveLength(1);
    expect(seen[0]![0]).toBe(LINK);
    expect(seen[0]![1]).toMatchObject({ method: "GET", credentials: "omit" });
    expect(seen[0]![1]!.headers).toBeUndefined();
    expect(r.log).toEqual(["litterbox saved 0 of 1000 bytes"]);
  });
  it("a copy of another size fails too", async () => {
    const r = await run(head(200, "512").get);
    expect((r as { e: UploadError }).e.kind).toBe("broken");
    expect((r as { e: UploadError }).e.message).toBe("Litterbox saved a broken copy (512 of 1000 bytes)");
  });
  it("the right size keeps the link", async () => {
    expect(await run(head(200, "1000").get)).toEqual({ ok: true, log: [] });
  });
  it("an answer it can't use keeps the link, and says why", async () => {
    expect((await run(head(404, "0").get)).log).toEqual(["litterbox copy not checked: HTTP 404"]);
    expect((await run(head(200, null).get)).log).toEqual(["litterbox copy not checked: no Content-Length"]);
    // What the browser does when the host sends no Access-Control-Allow-Origin, or there's no connection.
    const blocked = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    expect(await run(blocked)).toEqual({ ok: true, log: ["litterbox copy not checked: no answer it may read"] });
    const hangs = ((_: string, init?: RequestInit) => new Promise((_ok, fail) => init!.signal!.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    expect(await run(hangs, 1000, 20)).toEqual({ ok: true, log: ["litterbox copy not checked: no answer in 0.02 s"] });
    expect(CHECK_MS).toBe(10_000);
  });
});

describe("upload, then the check", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** An XMLHttpRequest whose POST answers [body] with 200. */
  function fakeXhr(body: string) {
    vi.stubGlobal("XMLHttpRequest", class {
      status = 0; responseText = ""; withCredentials = true; upload = { onprogress: null };
      onload: (() => void) | null = null; onerror = null; ontimeout = null; onabort: (() => void) | null = null;
      open() {}
      abort() { this.onabort?.(); }
      send() { setTimeout(() => { this.status = 200; this.responseText = body; this.onload?.(); }, 0); }
    });
  }
  const blob = new Blob([new Uint8Array(1000)], { type: "video/mp4" });

  it("a link to an empty copy isn't handed on; the right size is", async () => {
    fakeXhr(LINK);
    const empty = upload(lb, blob, "clip.mp4", undefined, () => {}, (h, link, sent, signal) => checkSaved(h, link, sent, signal, head(200, "0").get, CHECK_MS, () => {}));
    await expect(empty.done).rejects.toMatchObject({ kind: "empty" });
    const seen: [string, RequestInit | undefined][] = [];
    const good = upload(lb, blob, "clip.mp4", undefined, () => {}, (h, link, sent, signal) => checkSaved(h, link, sent, signal, head(200, "1000", seen).get, CHECK_MS, () => {}));
    await expect(good.done).resolves.toBe(LINK);
    expect(seen.map((s) => s[0])).toEqual([LINK]);
  });
  it("i.nuuls.com: its plain-text link is checked and handed on", async () => {
    fakeXhr("https://i.nuuls.com/Fv8po.mp4\n");
    const seen: [string, RequestInit | undefined][] = [];
    const job = upload(hostById("nuuls")!, blob, "video.mp4", undefined, () => {}, (h, link, sent, signal) => checkSaved(h, link, sent, signal, head(200, "1000", seen).get, CHECK_MS, () => {}));
    await expect(job.done).resolves.toBe("https://i.nuuls.com/Fv8po.mp4");
    expect(seen.map((s) => s[0])).toEqual(["https://i.nuuls.com/Fv8po.mp4"]);
  });
  it("Cancel while it looks stops the look", async () => {
    fakeXhr(LINK);
    let looked: AbortSignal | undefined;
    const job = upload(lb, blob, "clip.mp4", undefined, () => {}, (h, link, sent, signal) => {
      looked = signal;
      return checkSaved(h, link, sent, signal, ((_: string, init?: RequestInit) => new Promise((_ok, fail) => init!.signal!.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch, CHECK_MS, () => {});
    });
    await vi.waitFor(() => expect(looked).toBeDefined());
    job.cancel();
    await expect(job.done).rejects.toMatchObject({ kind: "cancelled" });
  });
});
