// data/thumbs.json: a ThumbHash (https://evanw.github.io/thumbhash/, ~25 bytes) of every thumbnail the
// overview shows, so each tile starts as a blurred likeness of its picture instead of an empty box.
// Kick's thumbnails are also made small (data/kick-thumbs/<video>.webp, 480x270, ~15 KB instead of
// Kick's 50-150 KB full-size frames) and served from the site; YouTube's own small ones are used as
// they are. Made at build time (astro.config.mjs). Each thumbnail is fetched once: the hashes and
// the small pictures are kept beside the cache file (THUMBS_CACHE; the Pages workflow keeps them
// between runs), so a build asks only for the new streams' and recordings' pictures, a few at a time.
//   keys: a YouTube video id, or a Kick thumbnail's path (its address without the signed query)
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { rgbaToThumbHash } from "thumbhash";

const youTube = (id) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`;
export const kickKey = (url) => { try { return new URL(url).pathname; } catch { return null; } };
/** The small copy's name for a Kick thumbnail's key (src/guide/guide.ts does the same), or null. */
export const kickFile = (key) => { const m = /\/videos\/([0-9a-f-]{36})\//.exec(key || ""); return m ? `${m[1]}.webp` : null; };
/** Where the small Kick pictures are kept, beside the cache file. */
export const kickDir = (cachePath) => join(dirname(cachePath), "kick-thumbs");

async function fetchPicture(url, tries = 3) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (r.status === 429 && tries > 1) { // too many: wait as long as it asks (or 10 s) and ask once more
    await new Promise((ok) => setTimeout(ok, Math.min(60, Number(r.headers.get("retry-after")) || 10) * 1000));
    return fetchPicture(url, tries - 1);
  }
  if (r.status === 404) return null; // gone: remembered as none
  if (!r.ok) throw new Error(`${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
async function hashOf(img) {
  const { data, info } = await sharp(img).resize(100, 100, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return Buffer.from(rgbaToThumbHash(info.width, info.height, data)).toString("base64");
}

/** { key: base64 ThumbHash } for the list's streams and the Kick recordings, the cache topped up;
 * the Kick recordings' small pictures are in kickDir(cachePath) afterwards. */
export async function thumbHashes(vods, kick, cachePath, log = () => {}) {
  let cache = {};
  try { cache = JSON.parse(await readFile(cachePath, "utf8")); } catch { /* first run */ }
  const dir = kickDir(cachePath);
  await mkdir(dir, { recursive: true });
  const have = new Set(await readdir(dir));
  const want = [
    ...vods.map((v) => [v.id, youTube(v.id)]),
    ...kick.filter((r) => r[6]).map((r) => [kickKey(r[6]), r[6]]).filter(([k]) => k),
  ];
  // New, or a Kick picture whose small copy isn't made yet.
  const todo = want.filter(([k]) => !(k in cache) || (cache[k] && kickFile(k) && !have.has(kickFile(k))));
  if (todo.length) log(`thumbnails: ${todo.length} to fetch`);
  const failed = {};
  const one = async ([k, url]) => {
    try {
      const img = await fetchPicture(url);
      cache[k] = img && await hashOf(img);
      const file = kickFile(k);
      if (img && file) await sharp(img).resize(480, 270, { fit: "cover" }).webp({ quality: 70 }).toFile(join(dir, file));
    } catch (e) { failed[e.message] = (failed[e.message] || 0) + 1; } // tried again next build
  };
  // YouTube's image servers take a few at once; Kick's API answers 429 to that, so one at a time, spaced.
  const fetchAll = async (list, atOnce, pause) => {
    for (let i = 0; i < list.length; i += atOnce) {
      await Promise.all(list.slice(i, i + atOnce).map(one));
      if (pause) await new Promise((r) => setTimeout(r, pause));
    }
  };
  const isKick = ([k]) => k.startsWith("/");
  await Promise.all([fetchAll(todo.filter((t) => !isKick(t)), 4, 0), fetchAll(todo.filter(isKick), 1, 400)]);
  const n = Object.values(failed).reduce((a, b) => a + b, 0);
  if (n) log(`thumbnails: ${n} couldn't be fetched (${Object.entries(failed).map(([e, c]) => `${e}: ${c}`).join(", ")})`);
  if (todo.length) await writeFile(cachePath, JSON.stringify(cache));
  // Recordings Kick has let go of: their small pictures go too.
  const keep = new Set(want.map(([k]) => kickFile(k)).filter(Boolean));
  for (const f of await readdir(dir)) if (!keep.has(f)) await rm(join(dir, f));
  return Object.fromEntries(want.filter(([k]) => cache[k]).map(([k]) => [k, cache[k]]));
}

/** The small Kick pictures the site serves, as [file name, where it is kept]: those with a hash. */
export async function kickPictures(hashes, cachePath) {
  const dir = kickDir(cachePath), have = new Set(await readdir(dir).catch(() => []));
  return Object.keys(hashes).map(kickFile).filter((f) => f && have.has(f)).map((f) => [f, join(dir, f)]);
}
