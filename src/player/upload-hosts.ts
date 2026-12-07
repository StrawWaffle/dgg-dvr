// Where clips can be uploaded, read from upload-hosts.json: a copy of glorp/pages/upload-hosts.json,
// the one description Glorp's app, Glorp's userscript and this site share (test/upload-hosts.test.ts
// fails when the copy differs). This page may only use hosts whose `for` names "dvr", that a plain
// web page can post to (cors), that take a form (flow "form"), take videos, and aren't switched off
// (today i.nuuls.com, and Litterbox, kept for when it works again). The others stay known so
// MY UPLOADS can name them (femboy.beauty, offline since 6 Dec 2026, says its links are dead), and so
// the shared fixtures can run against every host.
//
// The same file is published at https://strawwaffle.dev/glorp/upload-hosts.json, the same origin as
// this site. It's read at most once a day, and only to switch a host it already knows off (off,
// offNote): never to add a host or change where uploads go.
import file from "./upload-hosts.json";

export interface Expiry { code: string; label: string; hours: number }
/** How one upload is deleted later; `from` is where its secret is in the answer ("json:destroy"). */
export interface Delete { kind: "url" | "key" | "query"; from: string; method: string; header?: string; linkFrom?: string; urlHosts?: string[]; url?: string; param?: string }
export interface Host {
  id: string; label: string; longLabel?: string; terms: string; flow: string;
  endpoint?: string; fields?: Record<string, string>; fileField?: string; headers?: Record<string, string>;
  expiryField?: string; expiryHeader?: string; expiries?: Expiry[]; defaultExpiry?: string;
  answer?: string; linkHosts?: string[]; linkHasExtension?: boolean; maxBytes?: number;
  kinds: string[]; keeps: "forever" | "expiry" | "account" | "unknown"; keepsNote?: string;
  canDelete: "none" | "link" | "account"; delete?: Delete;
  chatPreviews: boolean; cors: boolean; off: boolean; offNote?: string;
  /** The projects that offer it (app, userscript, dvr). */
  for?: string[];
}
export const HOSTS: Host[] = (file.hosts as Host[]).map((h) => ({ ...h }));
export const DEFAULT_HOST: string = file.defaults.dvr;
export const hostById = (id: string | undefined): Host | undefined => HOSTS.find((h) => h.id === id);
/** Hosts this page may upload a video to. */
export const usable = (h: Host | undefined): h is Host =>
  !!h && !!h.for?.includes("dvr") && h.cors && h.flow === "form" && !h.off && !!h.endpoint && !!h.fileField && h.kinds.includes("video");
export const usableHosts = (): Host[] => HOSTS.filter(usable);
/** The host to use for a saved choice: unknown or switched off falls back to the file's default. */
export function pickHost(id: string | undefined): Host | undefined {
  const h = hostById(id);
  return usable(h) ? h : usable(hostById(DEFAULT_HOST)) ? hostById(DEFAULT_HOST) : usableHosts()[0];
}
/** The expiry to use for a saved code: unknown falls back to the host's default. */
export function pickExpiry(h: Host, code: string | undefined): Expiry | undefined {
  const list = h.expiries || [];
  return list.find((e) => e.code === code) || list.find((e) => e.code === h.defaultExpiry) || list[0];
}

// ---------- the host's answer ----------
export type AnswerError = "http" | "nolink" | "notours";
/** The link, and the delete secret when the host's `delete.from` finds one (this page doesn't use it). */
export type Answer = { link: string; deleteSecret?: string } | { error: AnswerError };
/** One step of a json answer path: a key of an object, or a number into a list ("files.0.url"). */
function step(o: unknown, k: string): unknown {
  if (Array.isArray(o)) return /^\d+$/.test(k) ? o[Number(k)] : undefined;
  return o && typeof o === "object" && Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined;
}
/** The trimmed text at [spec] in [body]: "text" is the body itself, "json:<path>" a string in it. */
function pick(spec: string, body: string): string | null {
  let v: unknown = body;
  const path = /^json:(.+)$/.exec(spec)?.[1];
  if (path) {
    try { v = path.split(".").reduce<unknown>(step, JSON.parse(body)); }
    catch { return null; }
  }
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
/** What a host's answer means: its link (and delete secret), or why there's none. Shared fixtures in test/. */
export function readAnswer(h: Host, status: number, body: string): Answer {
  if (status < 200 || status > 299) return { error: "http" };
  const link = pick(h.answer || "text", body);
  if (!link) return { error: "nolink" };
  if (!ours(h, link)) return { error: "notours" };
  const secret = h.delete?.from ? pick(h.delete.from, body) : null;
  return secret ? { link, deleteSecret: secret } : { link };
}
/** One of the host's own https links: one line, no spaces, on one of its domains, with a path. */
export function ours(h: Host, link: string): boolean {
  if (/\s/.test(link)) return false;
  let u: URL;
  try { u = new URL(link); } catch { return false; }
  return u.protocol === "https:" && !u.username && !u.password && !u.port && (h.linkHosts || []).includes(u.hostname)
    && u.pathname.replace(/\/+$/, "").length > 1 && link.startsWith(`https://${u.hostname}/`);
}

// ---------- the remote switch-off ----------
export const REMOTE_URL = "https://strawwaffle.dev/glorp/upload-hosts.json";
export type OffList = Record<string, string>; // host id -> note ("" for none)
/** The hosts a published copy switches off, among those already known. Anything else is ignored. */
export function offFrom(remote: unknown): OffList {
  const out: OffList = {};
  const hosts = remote && typeof remote === "object" ? (remote as { hosts?: unknown }).hosts : null;
  if (!Array.isArray(hosts)) return out;
  for (const r of hosts) {
    if (!r || typeof r !== "object") continue;
    const { id, off, offNote } = r as { id?: unknown; off?: unknown; offNote?: unknown };
    if (typeof id === "string" && off === true && hostById(id)) out[id] = typeof offNote === "string" ? offNote.replace(/[\u0000-\u001f]/g, " ").slice(0, 300) : "";
  }
  return out;
}
/** Switches the listed hosts off. Built-in switch-offs stay; nothing is switched back on. */
export function applyOff(list: OffList): void {
  for (const h of HOSTS) {
    if (!(h.id in list) || h.off) continue;
    h.off = true;
    if (list[h.id]) h.offNote = list[h.id];
  }
}

// ---------- uploading ----------
export class UploadError extends Error {
  constructor(readonly kind: AnswerError | "network" | "cancelled" | "empty" | "broken", message: string, readonly status = 0) { super(message); }
}
/** How long checkSaved waits for the host before taking the link as it is. */
export const CHECK_MS = 10_000;
/**
 * One GET request, stopped as soon as its headers are in (no cookies, no headers of ours, as the
 * upload), for what the host holds at [link]: hosts have handed back links to empty files.
 * i.nuuls.com's files send Access-Control-Allow-Origin: *, so the check runs there. Not HEAD:
 * files.catbox.moe allows other sites to read its GET answers but not its HEAD answers. A 2xx with a Content-Length of 0, or other
 * than the [sent] bytes, throws UploadError "empty" / "broken". Without such an answer (no
 * connection, timeout, not 2xx, no length, or one the browser won't let the page read: the host
 * sends no Access-Control-Allow-Origin) the link is taken, and the console says why it wasn't
 * checked. [signal] stops it (Cancel): that throws "cancelled".
 */
export async function checkSaved(h: Host, link: string, sent: number, signal?: AbortSignal,
  get: typeof fetch = (...a) => fetch(...a), ms = CHECK_MS, log: (text: string) => void = (t) => console.info(`[upload] ${t}`)): Promise<void> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  const cancel = () => stop.abort();
  signal?.addEventListener("abort", cancel);
  let length: number | null = null;
  try {
    const r = await get(link, { method: "GET", credentials: "omit", cache: "no-store", signal: stop.signal });
    stop.abort(); // the headers are all it needs: the file itself isn't downloaded
    if (!r.ok) { log(`${h.id} copy not checked: HTTP ${r.status}`); return; }
    const raw = r.headers.get("content-length")?.trim() || "";
    if (!/^\d+$/.test(raw)) { log(`${h.id} copy not checked: no Content-Length`); return; }
    length = Number(raw);
  } catch {
    if (signal?.aborted) throw new UploadError("cancelled", "cancelled");
    log(`${h.id} copy not checked: ${stop.signal.aborted ? `no answer in ${ms / 1000} s` : "no answer it may read"}`);
    return;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
  if (length === sent) return;
  log(`${h.id} saved ${length} of ${sent} bytes`);
  throw length === 0
    ? new UploadError("empty", `${h.label} saved an empty copy`)
    : new UploadError("broken", `${h.label} saved a broken copy (${length} of ${sent} bytes)`);
}
export interface Uploading { done: Promise<string>; cancel: () => void }
/**
 * Posts the file as the host's form (no cookies), reporting bytes sent, then checks what the host
 * kept (checkSaved). Resolves to the link.
 */
export function upload(h: Host, blob: Blob, name: string, expiry: Expiry | undefined, progress: (sent: number, of: number) => void,
  check: typeof checkSaved = checkSaved): Uploading {
  const xhr = new XMLHttpRequest();
  const looking = new AbortController();
  const done = new Promise<string>((ok, fail) => {
    if (!usable(h) || !h.endpoint!.startsWith("https://")) { fail(new UploadError("network", `${h.label} can't be used here`)); return; }
    const form = new FormData();
    for (const [k, v] of Object.entries(h.fields || {})) form.append(k, v);
    if (h.expiryField && expiry) form.append(h.expiryField, expiry.code);
    form.append(h.fileField!, blob, name);
    xhr.open("POST", h.endpoint!);
    for (const [k, v] of Object.entries(h.headers || {})) xhr.setRequestHeader(k, v);
    xhr.withCredentials = false;
    xhr.upload.onprogress = (e) => progress(e.loaded, e.lengthComputable ? e.total : blob.size);
    xhr.onerror = () => fail(new UploadError("network", `${h.label} isn't answering`));
    xhr.ontimeout = xhr.onerror;
    xhr.onabort = () => fail(new UploadError("cancelled", "cancelled"));
    xhr.onload = () => {
      const got = readAnswer(h, xhr.status, typeof xhr.responseText === "string" ? xhr.responseText : "");
      if ("error" in got) {
        fail(new UploadError(got.error, got.error === "http" ? `${h.label} turned it down (${xhr.status})` : `${h.label} didn't send a link back`, xhr.status));
        return;
      }
      let link = got.link;
      const ext = /\.\w+$/.exec(name)?.[0];
      if (h.linkHasExtension === false && ext && !/\.\w+$/.test(new URL(link).pathname)) link += ext;
      // The host's own link is looked at, before any extension of ours.
      check(h, got.link, blob.size, looking.signal).then(() => ok(link), fail);
    };
    xhr.send(form);
  });
  return { done, cancel: () => { xhr.abort(); looking.abort(); } };
}

// ---------- words ----------
export const bytesText = (n: number) => (n >= 1073741824 ? `${+(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const hoursText = (hours: number) => (hours % 24 === 0 ? `${hours / 24} DAY${hours === 24 ? "" : "S"}` : `${hours} HOUR${hours === 1 ? "" : "S"}`);
/** "DELETED AFTER 1 DAY", "KEPT FOR GOOD", "KEPT FOR AN UNKNOWN TIME", … */
export function keptText(h: Host, e: Expiry | undefined): string {
  if (h.keeps === "expiry") return e ? `DELETED AFTER ${hoursText(e.hours)}` : "DELETED AFTER A WHILE";
  return h.keeps === "forever" ? "KEPT FOR GOOD" : h.keeps === "unknown" ? "KEPT FOR AN UNKNOWN TIME" : "KEPT WHILE THE ACCOUNT KEEPS IT";
}
/** The host's facts as short tags: previewed in chat, delete, how long, size limit. */
export function tags(h: Host): string[] {
  const hrs = (h.expiries || []).map((e) => e.hours);
  const keep = h.keeps === "forever" ? "KEPT FOR GOOD" : h.keeps === "account" ? "KEPT WITH AN ACCOUNT"
    : h.keeps === "unknown" ? "KEPT FOR AN UNKNOWN TIME" : hrs.length ? `KEPT ${hoursText(Math.min(...hrs))}–${hoursText(Math.max(...hrs))}` : "KEPT FOR A WHILE";
  return [
    h.chatPreviews ? "PREVIEWED IN DGG CHAT" : "NOT PREVIEWED IN DGG CHAT",
    h.canDelete === "none" ? "CAN'T BE DELETED" : h.canDelete === "link" ? "CAN BE DELETED" : "DELETE WITH AN ACCOUNT",
    keep,
    ...(h.maxBytes ? [`UP TO ${bytesText(h.maxBytes)}`] : []),
  ];
}
