// The player's copy of the stream list (src/lib/tapes.ts says what and why), made from
// site/data/vods.json at build time (astro.config.mjs) and served the same way by `astro dev`.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const BUCKETS = 64;
/** Same as bucketOf in src/lib/tapes.ts (test/tapes.test.ts checks they agree). */
export function bucketOf(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h % BUCKETS;
}

/** A chapter's row in the LWOD sheet, as the player's third chapter element: "<sheet id>/<tab gid>/<row>". */
export const rowRef = ([, sheet, gid, row]) => `${sheet}/${gid}/${row}`;

/** { "data/tapes.json": text, "data/chapters/<n>.json": text, … } from the list's records.
 * `rows` ({video: [[seconds, sheet id, tab gid, row]]}, data/lwod-rows.json and
 * data/lwod-archive-rows.json) gives a chapter its sheet row when the seconds match. */
export function tapeFiles(vods, rows = {}) {
  const files = new Map();
  files.set("data/tapes.json", JSON.stringify(vods.map((v) => [v.id, v.title, v.date, v.start, v.duration, v.source, v.fixes])));
  const buckets = Array.from({ length: BUCKETS }, () => ({}));
  for (const v of vods) {
    const at = new Map((rows[v.id] || []).map((r) => [r[0], r]));
    buckets[bucketOf(v.id)][v.id] = v.chapters.map((c) => (at.has(c[0]) ? [c[0], c[1], rowRef(at.get(c[0]))] : c));
  }
  buckets.forEach((b, i) => files.set(`data/chapters/${i}.json`, JSON.stringify(b)));
  return files;
}

/** The row files in the repo's data/ (two folders up from site/data/vods.json); a missing one
 * leaves those chapters without a link. */
export async function lwodRows(vodsPath) {
  const out = {};
  for (const name of ["lwod-archive-rows.json", "lwod-rows.json"]) {
    const text = await readFile(new URL(`../../data/${name}`, pathToFileURL(vodsPath)), "utf8").catch(() => "{}");
    Object.assign(out, JSON.parse(text));
  }
  return out;
}

export async function tapeFilesFrom(vodsPath) {
  return tapeFiles(JSON.parse(await readFile(vodsPath, "utf8")), await lwodRows(vodsPath));
}
