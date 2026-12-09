// Community shows beside Destiny's own streams (shows.json, which the updater reads too): anythingelse,
// The Blue Wave (imreallyimportant's streams titled so, and Destiny's own when it's on his), The Lesser
// Evil (YouTube, named on the 24 h clock).
import data from "./shows.json";
import type { VodRecord } from "./types";

export interface Show {
  id: string; name: string; short: string; kick?: string; title?: string; not?: string; chapter?: string;
  youtube?: string; list?: boolean; badge?: boolean;
  /** Primary and secondary, from its logo. */
  colors?: [string, string];
}
export const SHOWS: Show[] = (data.shows as Partial<Show>[]).map((s) => ({ ...s, short: s.short ?? s.name ?? "" }) as Show);

const re = (p: string | undefined) => (p ? new RegExp(p, "i") : null);
const compiled = new Map(SHOWS.map((s) => [s.id, { title: re(s.title), not: re(s.not), chapter: re(s.chapter) }]));

/** True when a stream titled `title` counts as the show (always, for a show without a title pattern). */
export function showTitle(s: Show, title: string | null | undefined): boolean {
  const c = compiled.get(s.id)!, t = title || "";
  return !c.title || (c.title.test(t) && !c.not?.test(t));
}

/** The show a Kick recording of `channel` titled `title` belongs to, if any. */
export function kickShow(channel: string, title: string | null | undefined): Show | null {
  const ch = channel.toLowerCase();
  return SHOWS.find((s) => s.kick === ch && showTitle(s, title)) ?? null;
}

/** The show chat's YouTube embed named `name` is, if any. */
export function youtubeShow(name: string): Show | null {
  const n = name.toLowerCase();
  return SHOWS.find((s) => s.youtube?.toLowerCase() === n) ?? null;
}

/** Where the show is on one of Destiny's streams: the first chapter that marks it (its time), 0 when
 * only the title says so, null when it isn't on that stream. */
export function destinyShowAt(s: Show, v: VodRecord): number | null {
  const c = compiled.get(s.id)!;
  if (!c.chapter) return null;
  const ch = v.chapters.find(([, label]) => c.chapter!.test(label));
  if (ch) return ch[0];
  return c.title && showTitle(s, v.title) ? 0 : null;
}

/** True when one of Destiny's chapters, labelled so, is the show on his stream. */
export function chapterIs(s: Show, label: string): boolean {
  return !!compiled.get(s.id)?.chapter?.test(label);
}

export const showById = (id: string): Show | null => SHOWS.find((s) => s.id === id) ?? null;
