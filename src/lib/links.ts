// Links into the player, and what can be pasted into it.
import { linkTime, parseTime } from "./time";

/** A pasted YouTube link (or bare video id) as { id, t }, or null. */
export function parseVideoLink(text: string): { id: string; t: string | null } | null {
  text = String(text || "").trim();
  if (/^[\w-]{11}$/.test(text)) return { id: text, t: null };
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(text) ? text : "https://" + text); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.slice(1, 12);
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id = u.searchParams.get("v") || /^\/(?:live|shorts|embed|v)\/([\w-]{11})/.exec(u.pathname)?.[1] || null;
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  const t = u.searchParams.get("t") || u.searchParams.get("start");
  return { id, t: t && /^(\d+|(\d+h)?(\d+m)?(\d+s)?)$/.test(t) ? t : null };
}

/** A Kick VOD's page (kick.com/<channel>/videos/<id>, or the older /video/<id>'s with a channel), and its ?t=. */
export function parseKickPage(text: string): { channel: string; id: string; t: number } | null {
  const m = /^(?:https?:\/\/)?(?:www\.)?kick\.com\/([\w-]{1,30})\/videos\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?(?:[?#](.*))?$/i.exec(text.trim());
  return m ? { channel: m[1]!.toLowerCase(), id: m[2]!.toLowerCase(), t: parseTime(new URLSearchParams(m[3] ?? "").get("t")) ?? 0 } : null;
}

/** A Kick channel's own page (kick.com/<channel>): whoever streams there now. */
export function parseKickChannel(text: string): string | null {
  const m = /^(?:https?:\/\/)?(?:www\.)?kick\.com\/([\w-]{1,30})\/?(?:[?#].*)?$/i.exec(text.trim());
  return m && !/^(browse|following|categories|category|clips|search|terms-of-service|privacy-policy)$/i.test(m[1]!) ? m[1]!.toLowerCase() : null;
}

// ---------- Kick recordings ----------
// Kick's recordings are HLS playlists on stream.kick.com, which any site may load.
export const isKickPlaylist = (u: string | null | undefined) => /^https:\/\/stream\.kick\.com\/.+\.m3u8(\?.*)?$/.test(u || "");

/** Kick's recording paths carry the go-live minute (UTC): .../2026/12/3/4/19/<recording>/media/... */
export function kickPathStart(u: string): number | null {
  const m = /\/(20\d\d)\/(\d{1,2})\/(\d{1,2})\/(\d{1,2})\/(\d{1,2})\/[\w-]+\/media\//.exec(u || "");
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!) / 1000 : null;
}

/** A short id for a recording, for positions, chat sync and the address: its last path part. */
export const kickId = (u: string) => "kick-" + (/\/([\w-]+)\/media\//.exec(u || "")?.[1] ?? "video");

// ---------- the player's addresses ----------
/** One of the list's streams (or any YouTube video) at t seconds. */
/** Chat replay without video (player/clock.ts): from start for len seconds, opening at the unix time at. */
export function clockUrl(start: number, len: number, at: number, title = ""): string {
  const q = new URLSearchParams({ chat: String(Math.floor(start)), len: String(Math.round(len)) });
  if (title) q.set("title", title);
  q.set("t", linkTime(Math.max(0, at - start)));
  return `watch.html?${q}`;
}
export const watchUrl = (id: string, t = 0) => `watch.html?v=${encodeURIComponent(id)}${t > 1 ? "&t=" + linkTime(t) : ""}`;

/** A Kick recording at t seconds, with destiny.gg chat from then. */
export function kickWatchUrl(rec: { src: string; start?: number | null; title?: string; exp?: number | null; live?: boolean; channel?: string }, t = 0): string {
  const u = new URLSearchParams({ kick: rec.src });
  if (rec.live) u.set("live", "1");
  if (rec.live && rec.channel) u.set("ch", rec.channel);
  if (rec.start) u.set("start", String(rec.start));
  if (rec.title) u.set("title", rec.title.slice(0, 200));
  if (rec.exp) u.set("exp", String(rec.exp));
  if (t > 1) u.set("t", linkTime(t));
  return "watch.html?" + u;
}

/** A chapter's LWOD sheet row ("<sheet id>/<tab gid>/<row>", scripts/site-data.mjs) as a link to that row. */
export function sheetRowUrl(ref: string): string | null {
  const m = /^([\w-]+)\/(\d+)\/(\d+)$/.exec(ref);
  return m ? `https://docs.google.com/spreadsheets/d/${m[1]}/edit#gid=${m[2]}&range=A${m[3]}` : null;
}

/** A recording's id alone (&kick=<id>): enough for the ones in data/kick-vods.json, which has the rest. */
export const isKickId = (s: string | null | undefined) => /^[\w-]{12}$/.test(s || "");
export const recordingId = (src: string) => kickId(src).slice("kick-".length);

/** A Kick VOD this site doesn't list, as the server knows it once somebody looked it up (auth/src/app.ts). */
export interface LookedUp { src: string; start: number | null; title: string; channel: string; exp: number | null }
/** The ones met on this visit, by recording id: their addresses can be short too. */
export const lookedUp = new Map<string, LookedUp>();
export async function askLookedUp(id: string): Promise<LookedUp | null> {
  const v = lookedUp.get(id) ?? (await fetch(`/dgg-dvr/auth/api/kick-recording/${id}`).then((r) => (r.ok ? (r.json() as Promise<LookedUp>) : null)).catch(() => null));
  if (v) lookedUp.set(id, v);
  return v;
}

// ---------- short links ----------
// strawwaffle.dev/v/<video>/<where> and /k/<Kick recording>/<where>. Where: a time (55m33s), a part
// (1h0m0s-1h0m30s) or a message (m<unix time>-<nick>); nothing for the start. The web server sends
// them on to watch.html?v=<video>&at=<where> (the workspace's infra/, Caddyfile), so they need no
// list kept anywhere; dgg-archive's clip_backup.py reads them too.
/** A player's address as a short link, or as it is when it says more than a short one can. */
export function shortLink(url: string): string {
  const u = new URL(url), q = u.searchParams, kind = q.has("v") ? "v" : "k", id = q.get("v") ?? q.get("kick");
  const only = new Set([kind === "v" ? "v" : "kick", "t", "clip", "m"]);
  if (!id || !(kind === "v" ? /^[\w-]{11}$/.test(id) : isKickId(id)) || [...q.keys()].some((k) => !only.has(k))) return url;
  const clip = q.get("clip"), m = q.get("m"), t = q.get("t");
  if (clip && m) return url;
  const where = m ? `m${encodeURIComponent(m)}` : clip ?? (t === "0s" ? "" : t ?? "");
  return `${u.origin}/${kind}/${id}${where ? "/" + where : ""}`;
}
/** The address of a short link's &at= as its own parameters; any other address as it is. */
export function expandAt(q: URLSearchParams): URLSearchParams {
  const at = q.get("at");
  if (at === null) return q;
  const out = new URLSearchParams(q);
  out.delete("at");
  if (at.startsWith("m") && at.length > 1) out.set("m", at.slice(1)); else if (at.includes("-")) out.set("clip", at); else if (at) out.set("t", at);
  return out;
}

// ---------- a part of a tape ----------
/** A link's &clip=: from a to b, in seconds of the tape. */
export interface Span { a: number; b: number }
export const clipParam = ({ a, b }: Span) => `${linkTime(a)}-${linkTime(Math.ceil(b))}`;
export function parseClip(v: string | null | undefined): Span | null {
  const [x, y, more] = (v || "").split("-");
  const a = parseTime(x), b = parseTime(y);
  return more === undefined && a !== null && b !== null && b > a ? { a, b } : null;
}
