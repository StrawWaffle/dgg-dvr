// Time zones: the viewer's chosen zone ("" = the browser's own), kept in localStorage with the
// overview's other settings, and calendar parts of unix times in a zone.
import { pad2 } from "./time";

export function prefZone(): string {
  try { return JSON.parse(localStorage.getItem("dvr:guide") || "{}").tz || ""; } catch { return ""; }
}
export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const zoneName = (tz: string) => tz || browserZone();

export interface ZoneParts { y: number; m: number; d: number; h: number; mi: number; s: number; dow: number }

const zoneFormats = new Map<string, Intl.DateTimeFormat>();
// Both are slow-ish (Intl formatting) and the overview asks for thousands, so answers are kept.
const partsMemo = new Map<string, ZoneParts>();
const timeMemo = new Map<string, number>();

/** Calendar parts of a unix time in a zone. */
export function zoneParts(unix: number, tz: string): ZoneParts {
  const zone = zoneName(tz), key = zone + unix;
  const hit = partsMemo.get(key);
  if (hit) return { ...hit };
  if (partsMemo.size > 50000) partsMemo.clear();
  let f = zoneFormats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    zoneFormats.set(zone, f);
  }
  const p: Record<string, number> = {};
  for (const { type, value } of f.formatToParts(new Date(unix * 1000))) p[type] = +value;
  const parts: ZoneParts = { y: p.year!, m: p.month!, d: p.day!, h: p.hour! % 24, mi: p.minute!, s: p.second!, dow: 0 };
  parts.dow = new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
  partsMemo.set(key, parts);
  return { ...parts };
}

/** Unix time of a wall-clock moment (y, m 1-12, d, h, mi, s) in a zone; DST-safe. */
export function zoneTime(y: number, m: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const want = Date.UTC(y, m - 1, d, h, mi, s) / 1000, key = `${zoneName(tz)}${want}`;
  const hit = timeMemo.get(key);
  if (hit !== undefined) return hit;
  if (timeMemo.size > 50000) timeMemo.clear();
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = zoneParts(guess, tz);
    guess += want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) / 1000;
  }
  timeMemo.set(key, guess);
  return guess;
}

/** Zones for a picker: common ones first, then every zone the browser knows. */
export function zoneOptions(): { common: [string, string][]; all: string[] } {
  const common: [string, string][] = [["America/New_York", "US Eastern"], ["America/Chicago", "US Central"], ["America/Los_Angeles", "US Pacific"], ["UTC", "UTC"], ["Europe/London", "London"], ["Europe/Berlin", "Central Europe"]];
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return { common, all: all.filter((z) => !common.some(([c]) => c === z)) };
}

/** "2026-12-03 04:19" in the zone picked on the overview (the browser's own when none is). */
export function stamp(u: number): string {
  const p = zoneParts(u, prefZone());
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}`;
}
