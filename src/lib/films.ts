// Chat's movie nights (site/data/movies.json, written by scripts/movies.py from DinkDonk's watch log):
// the overview's DINKDONK channel, and the player's film clock.
import { pad2 } from "./time";

/** data/movies.json, one entry with its empty end left out (scripts/movies.py). */
export type FilmRow = [at: number, title: string, tv?: number, minutes?: number, year?: number, conductor?: string, picker?: string,
  how?: string, rating?: string, notes?: string, dateOnly?: number];

export interface Film {
  /** Unix time DinkDonk has it starting; midnight in New York when it only had the date. */
  at: number;
  title: string;
  tv: boolean;
  /** 0: nobody knew. */
  minutes: number;
  year: number;
  conductor: string; picker: string; how: string;
  /** DinkDonk's id of its rating, for the link to the result. */
  rating: string;
  notes: string;
  dateOnly: boolean;
}

export const filmFrom = ([at, title, tv = 0, minutes = 0, year = 0, conductor = "", picker = "", how = "", rating = "", notes = "", dateOnly = 0]: FilmRow): Film =>
  ({ at, title, tv: !!tv, minutes, year, conductor, picker, how, rating, notes, dateOnly: !!dateOnly });

export const filmName = (f: Film) => (f.year ? `${f.title} (${f.year})` : f.title);
export const ratingUrl = (id: string) => `https://dinkdonk.mov/rate/${encodeURIComponent(id)}/results`;

/** Chat before the film in its replay: a start logged late is still inside it. */
export const LEAD = 1800;
/** And after it, for one logged early. */
const TAIL = 2700;
/** With no start of the viewer's own, the replay opens this long before the film. */
export const OPENS_BEFORE = 300;
/** A film nobody knew the length of. */
const UNKNOWN = 3 * 3600;

/** The film in a replay window: where it starts (seconds in), how long it runs (0: not known), and
 *  whether that start is a viewer's own (FILM STARTS HERE) and not DinkDonk's. */
export interface FilmSpan { at: number; run: number; own: boolean }

/** Chat during a film (player/clock.ts). &run= is the film's length and says the replay is a film's;
 *  its start is LEAD in unless the link says &film=. Only the date known: that day's chat. */
export function filmUrl(f: Film): string {
  const day = f.dateOnly, run = f.minutes * 60;
  const q = new URLSearchParams({ chat: String(day ? f.at : f.at - LEAD), len: String(day ? 86400 : LEAD + (run || UNKNOWN) + TAIL), title: filmName(f).slice(0, 120) });
  if (!day) q.set("run", String(run));
  return `watch.html?${q}`;
}

/** A replay address's film, or null. own: the start this viewer set for it before. */
export function filmSpan(q: URLSearchParams, len: number, own: number | null): FilmSpan | null {
  const run = q.get("run");
  if (run === null || !/^\d{1,5}$/.test(run)) return null;
  const said = /^\d{1,6}$/.test(q.get("film") || "") ? +q.get("film")! : own;
  const at = said !== null && said < len ? said : Math.min(LEAD, len);
  return { at, run: +run, own: said !== null && said < len };
}

/** Where a replay without &t= opens: at the start the viewer set, or a little before DinkDonk's. */
export const filmOpensAt = (f: FilmSpan) => (f.own ? f.at : Math.max(0, f.at - OPENS_BEFORE));

/** The film's part of a link to it. */
export function filmParams(q: URLSearchParams, f: FilmSpan): void {
  q.set("run", String(f.run));
  if (f.own) q.set("film", String(f.at));
}

/** "-4:12", "12:34", "1:02:03": a time in the film, before it with a minus. */
export function filmTime(s: number): string {
  const x = s < 0 ? Math.ceil(-s) : Math.floor(s), h = Math.floor(x / 3600), m = Math.floor(x / 60) % 60;
  return (s < 0 && x ? "-" : "") + (h ? `${h}:${pad2(m)}` : m) + ":" + pad2(x % 60);
}

/** The replay in chapters, so the activity strip marks the film and the chapter keys go to its start. */
export function filmChapters(f: FilmSpan, len: number): [number, string][] {
  const out: [number, string][] = f.at > 0 ? [[0, "Before the film"]] : [];
  out.push([f.at, "The film"]);
  if (f.run && f.at + f.run < len) out.push([f.at + f.run, "After the film"]);
  return out;
}

// ---------- finding one ----------
export type FilmKind = "" | "film" | "tv";
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const text = new WeakMap<Film, string>();

/** The films with every word typed in the title, the names, the notes or the date (`date`: "2024-02-17"
 *  in the viewer's zone; "2024-02" finds a month). "In quotes" stays together. */
export function findFilms(films: Film[], q: string, kind: FilmKind, date: (at: number) => string): Film[] {
  const words = [...plain(q).matchAll(/"([^"]+)"?|(\S+)/g)].map((m) => (m[1] ?? m[2]!).trim()).filter(Boolean);
  return films.filter((f) => {
    if (kind && (kind === "tv") !== f.tv) return false;
    if (!words.length) return true;
    let t = text.get(f);
    if (t === undefined) text.set(f, (t = plain([filmName(f), f.conductor, f.picker, f.notes].join("\n"))));
    return words.every((w) => t.includes(w) || (/^\d{4}(-\d\d){0,2}$/.test(w) && date(f.at).startsWith(w)));
  });
}
