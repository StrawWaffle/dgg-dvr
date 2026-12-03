// The player's copy of the stream list (src/lib/tapes.ts says what and why), made from
// site/data/vods.json at build time (astro.config.mjs) and served the same way by `astro dev`.
import { readFile } from "node:fs/promises";

export const BUCKETS = 64;
/** Same as bucketOf in src/lib/tapes.ts (test/tapes.test.ts checks they agree). */
export function bucketOf(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % BUCKETS;
}

/** { "data/tapes.json": text, "data/chapters/<n>.json": text, … } from the list's records. */
export function tapeFiles(vods) {
  const files = new Map();
  files.set("data/tapes.json", JSON.stringify(vods.map((v) => [v.id, v.title, v.date, v.start, v.duration, v.source, v.fixes])));
  const buckets = Array.from({ length: BUCKETS }, () => ({}));
  for (const v of vods) buckets[bucketOf(v.id)][v.id] = v.chapters;
  buckets.forEach((b, i) => files.set(`data/chapters/${i}.json`, JSON.stringify(b)));
  return files;
}

export async function tapeFilesFrom(vodsPath) {
  return tapeFiles(JSON.parse(await readFile(vodsPath, "utf8")));
}
