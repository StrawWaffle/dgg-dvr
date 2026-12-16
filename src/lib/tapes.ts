// The player's own copy of the stream list, made at build (scripts/site-data.mjs) from
// data/vods.json, which stays as it is for the overview and anyone reading it:
//   data/tapes.json            every stream without its chapters: [id, title, date, start, duration, source, fixes, joins?]
//   data/chapters/<n>.json     { id: chapters } for the streams in bucket n (bucketOf)
// The full list is 700 KB gzipped, nearly all chapters; the player needs only the open tape's.
// Buckets go by the video id, so the player can fetch a tape's chapters alongside the list.
import type { VodRecord } from "./types";

export type TapeRow = [id: string, title: string, date: string, start: number, duration: number, source: string, fixes: [number, number][], joins?: [number, number][]];

export const BUCKETS = 64;
/** The chapters file a video id is in (FNV-1a; scripts/site-data.mjs does the same). */
export function bucketOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % BUCKETS;
}

/** A row of data/tapes.json as a stream, its chapters still to come. */
export const fromRow = ([id, title, date, start, duration, source, fixes, joins]: TapeRow): VodRecord =>
  ({ id, title, date, start, duration, source, fixes, ...(joins ? { joins } : {}), chapters: [] });
