// data/thumbs.json: a ThumbHash (https://evanw.github.io/thumbhash/, ~25 bytes) of every thumbnail the
// overview shows, so each tile starts as a blurred likeness of its picture instead of an empty box.
// Made at build time (astro.config.mjs). Each thumbnail is fetched once: the hashes are kept in a
// cache file (THUMBS_CACHE; the Pages workflow keeps it between runs), so a build asks only for
// the new streams' and recordings' pictures, a few at a time.
//   keys: a YouTube video id, or a Kick thumbnail's path (its address without the signed query)
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import sharp from "sharp";
import { rgbaToThumbHash } from "thumbhash";

const AT_ONCE = 4;
const youTube = (id) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`;
export const kickKey = (url) => { try { return new URL(url).pathname; } catch { return null; } };

async function hashOf(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (r.status === 404) return null; // gone: remembered as none
  if (!r.ok) throw new Error(`${r.status}`);
  const { data, info } = await sharp(Buffer.from(await r.arrayBuffer()))
    .resize(100, 100, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return Buffer.from(rgbaToThumbHash(info.width, info.height, data)).toString("base64");
}

/** { key: base64 ThumbHash } for the list's streams and the Kick recordings, the cache topped up. */
export async function thumbHashes(vods, kick, cachePath, log = () => {}) {
  let cache = {};
  try { cache = JSON.parse(await readFile(cachePath, "utf8")); } catch { /* first run */ }
  const want = [
    ...vods.map((v) => [v.id, youTube(v.id)]),
    ...kick.filter((r) => r[6]).map((r) => [kickKey(r[6]), r[6]]).filter(([k]) => k),
  ];
  const todo = want.filter(([k]) => !(k in cache));
  if (todo.length) log(`thumbnails: ${todo.length} new to hash`);
  // YouTube's image servers take a few at once; Kick's API answers 429 to that, so one at a time, spaced.
  const failed = {};
  const fetchAll = async (list, atOnce, pause) => {
    for (let i = 0; i < list.length; i += atOnce) {
      await Promise.all(list.slice(i, i + atOnce).map(async ([k, url]) => {
        try { cache[k] = await hashOf(url); } catch (e) { failed[e.message] = (failed[e.message] || 0) + 1; } // tried again next build
      }));
      if (pause) await new Promise((r) => setTimeout(r, pause));
    }
  };
  const isKick = ([k]) => k.startsWith("/");
  await Promise.all([fetchAll(todo.filter((t) => !isKick(t)), 4, 0), fetchAll(todo.filter(isKick), 1, 400)]);
  const n = Object.values(failed).reduce((a, b) => a + b, 0);
  if (n) log(`thumbnails: ${n} couldn't be fetched (${Object.entries(failed).map(([e, c]) => `${e}: ${c}`).join(", ")})`);
  if (todo.length) { await mkdir(dirname(cachePath), { recursive: true }); await writeFile(cachePath, JSON.stringify(cache)); }
  return Object.fromEntries(want.filter(([k]) => cache[k]).map(([k]) => [k, cache[k]]));
}
