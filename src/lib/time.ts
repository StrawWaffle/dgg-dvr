// Times as the pages write and read them.

export const pad2 = (n: number) => String(n).padStart(2, "0");

/** "1:02:03" or "2:03": a video time on the player. */
export function fmt(s: number): string {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h ? h + ":" + pad2(m) : m) + ":" + pad2(x);
}

/** "1:02:03", always with hours: segment times on the overview. */
export function hmsLong(s: number): string {
  s = Math.max(0, Math.floor(s));
  return `${Math.floor(s / 3600)}:${pad2(Math.floor(s / 60) % 60)}:${pad2(s % 60)}`;
}

/** "1:02": a stream's length. */
export function hm(s: number): string {
  s = Math.max(0, Math.floor(s));
  return `${Math.floor(s / 3600)}:${pad2(Math.floor(s / 60) % 60)}`;
}

/** "1:02:03" or "2:03", rounded: clip marks, which readHms reads back. */
export function hmsRound(s: number): string {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h ? `${h}:${pad2(m)}` : `${m}`) + `:${pad2(x)}`;
}

/** What was typed as a time: "1:02:03", "62:03" or "3723". */
export function readHms(text: string): number | null {
  const parts = String(text).trim().split(":").map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((t, n) => t * 60 + n, 0);
}

/** "1h2m3s": a time in a link (&t=). */
export function linkTime(s: number): string {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
  return (h ? h + "h" : "") + (h || m ? m + "m" : "") + x + "s";
}

/** A link's &t=: "1h2m3s", "2m", or plain seconds. */
export function parseTime(v: string | null | undefined): number | null {
  if (!v) return null;
  if (/^\d+$/.test(v)) return +v;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v);
  return m ? (+(m[1] ?? 0) || 0) * 3600 + (+(m[2] ?? 0) || 0) * 60 + (+(m[3] ?? 0) || 0) : null;
}

/** A unix time as vyneer's logs take it: 2026-12-03T04:19:00Z. */
export const iso = (u: number) => new Date(u * 1000).toISOString().replace(".000", "");

/** A stream's title without OmniBased's "2026-12-01 destiny " in front. */
export const cleanTitle = (t: string) => t.replace(/^\d{4}[- ]\d\d[- ]\d\d\s+(destiny\s+)?/i, "") || t;
