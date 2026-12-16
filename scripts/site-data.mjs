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
  files.set("data/tapes.json", JSON.stringify(vods.map((v) => [v.id, v.title, v.date, v.start, v.duration, v.source, v.fixes, ...(v.joins ? [v.joins] : [])])));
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

/** One level of a YouTube storyboard spec (scripts/storyboards.py) as the player's record:
 * [sheet URL with $M for the sheet number, tile width, tile height, frames, columns, rows, ms per frame].
 * The spec is "<base with $L and $N>|<level 0>|<level 1>|…", each level "w#h#frames#cols#rows#ms#name#sigh".
 * The level picked is the widest one up to 180 px (Kick's previews are 180x101). */
export function boardOf(spec) {
  const [base, ...levels] = spec.split("|");
  /** @type {[string, number, number, number, number, number, number] | null} */
  let best = null;
  for (const [i, l] of levels.entries()) {
    const [w, h, count, cols, rows, ms, name, sigh] = l.split("#");
    if (!sigh || !name || +w > 180 || (best && +w <= best[1])) continue;
    const url = base.replace("$L", String(i)).replace("$N", name) + "&sigh=" + encodeURIComponent(sigh);
    best = [url, +w, +h, +count, +cols, +rows, +ms];
  }
  return best;
}

/** { "data/boards/<n>.json": text } from data/storyboards*.json ({video: spec}), bucketed as the chapters. */
export function boardFiles(specs) {
  const buckets = Array.from({ length: BUCKETS }, () => ({}));
  for (const [id, spec] of Object.entries(specs)) { const b = boardOf(spec); if (b) buckets[bucketOf(id)][id] = b; }
  return new Map(buckets.map((b, i) => [`data/boards/${i}.json`, JSON.stringify(b)]));
}

export async function tapeFilesFrom(vodsPath) {
  const files = tapeFiles(JSON.parse(await readFile(vodsPath, "utf8")), await lwodRows(vodsPath));
  const specs = {};
  for (const name of ["storyboards-backfill.json", "storyboards.json"]) {
    Object.assign(specs, JSON.parse(await readFile(new URL(`../../data/${name}`, pathToFileURL(vodsPath)), "utf8").catch(() => "{}")));
  }
  for (const [path, text] of boardFiles(specs)) files.set(path, text);
  return files;
}
