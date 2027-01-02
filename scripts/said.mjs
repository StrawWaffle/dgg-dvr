// Transcript search ("SAID"), made at build time (astro.config.mjs) from data/transcripts/<id>.txt
// (scripts/transcripts.py) and served the same way by `astro dev`. Every file is small, so a search
// fetches only the few it needs (src/lib/said.ts reads them):
//   data/said/index.json      { v, streams: [[id, hours, hash, cat, start]] newest first, shards: [first word of each], stop: [words],
//                             tapes: { id: {ch, title, start, end, src?, exp?} } for those not in vods.json }
//                             cat: "dy" Destiny on YouTube (vods.json), "dk" Destiny on Kick, "ae" anythingelse,
//                             "ek" another Kick channel chat embedded, "ey" a YouTube video chat embedded
//                             (data/transcripts/tapes.json, scripts/transcripts.py).
//   data/said/i/<n>.txt       index shard n: "<word>\t<postings>" lines in word order. A posting is a
//                             stream's place in `streams` and a minute of its video, as
//                             stream * 2048 + minute, the list rising, written as base-36 gaps joined by ",".
//   data/said/t/<id>/<h>.txt  hour h of a stream's transcript, "<second>\t<words>" lines, fetched for
//                             the lines a result shows.
//   data/said/streams.json    { v, streams: [[id, hours, hash]] }: which streams have a transcript, no
//                             words. Public, for the player's SAID tab; index.json and i/ are for the
//                             people let in (auth/), and t/ is limited per IP for everyone else.
//   data/said/all/index.json, data/said/all/i/<n>.txt
//                             the same index over every stream, for admins only (auth/). The one at
//                             data/said/ has Destiny's own streams only (DESTINY: dy, dk), for the people
//                             on the search list (owner, 19 Dec 2026). Both read the same t/.
// The videos cut from streams (data/transcripts/edits/<id>.txt, scripts/edits.py) have their lines in t/ and are in
// streams.json, for the player; the indexes leave them out, as the stream they're from is there.
// Words in too many minutes to be worth a lookup (STOP) are left out of the index; a search uses
// the rest.
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

export const MINUTES = 2048; // minutes a stream can have in the index (34 h)
export const STOP = 40000; // postings above which a word is too common to index
const SHARD = 48000; // characters an index shard holds, about (a lone common word may take more)

/** Words as the search sees them. Same as tokens() in src/lib/said.ts (test/said.test.ts checks). */
export function tokens(text) {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’]/g, "").match(/[a-z0-9]+/g) || [];
}

const hash = (s) => createHash("sha1").update(s).digest("hex").slice(0, 10);

/** The kinds of stream in the index for the people on the search list; admins get every kind (all/). */
export const DESTINY = new Set(["dy", "dk"]);

/** Map of published path -> text, from the transcripts of the streams in vods and the other tapes (newest first). */
export function saidFiles(vods, transcripts, tapes = {}, edits = new Map()) {
  const files = new Map();
  // One that's also here as a video chat embedded: the lines with the cuts.
  transcripts = new Map([...transcripts].map(([id, text]) => [id, edits.get(id) ?? text]));
  const extra = Object.entries(tapes).filter(([id]) => transcripts.has(id)).map(([id, t]) => ({ id, start: t.start, cat: t.cat, t }));
  const streams = vods.filter((v) => transcripts.has(v.id)).map((v) => ({ id: v.id, start: v.start, cat: "dy" }))
    .concat(extra).sort((a, b) => b.start - a.start);
  const meta = [], videos = [...edits.keys()].filter((id) => !streams.some((v) => v.id === id));
  for (const v of [...streams, ...videos.map((id) => ({ id, cat: "", start: 0 }))]) {
    const text = transcripts.get(v.id) ?? edits.get(v.id);
    const hours = new Map();
    let last = 0;
    for (const line of text.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab < 1) continue;
      const sec = +line.slice(0, tab);
      const minute = Math.floor(sec / 60);
      if (minute >= MINUTES) continue;
      last = sec;
      const h = Math.floor(sec / 3600);
      if (!hours.has(h)) hours.set(h, []);
      hours.get(h).push(line);
    }
    const n = Math.floor(last / 3600) + 1;
    const h = hash(text);
    for (let i = 0; i < n; i++) files.set(`data/said/t/${v.id}/${i}.txt`, (hours.get(i) || []).join("\n"));
    meta.push([v.id, n, h, v.cat, v.start]);
  }
  const all = index(files, "data/said/all/", meta.filter((m) => m[3]), transcripts);
  const destiny = index(files, "data/said/", meta.filter((m) => DESTINY.has(m[3])), transcripts);
  const v = hash([...files.values()].join("\u0000"));
  const info = {};
  for (const { id, t } of extra) info[id] = { ch: t.channel, title: t.title, start: t.start, end: t.end, ...(t.src ? { src: t.src } : {}), ...(t.exp ? { exp: t.exp } : {}) };
  const tapesOf = (m) => Object.fromEntries(m.filter(([id]) => info[id]).map(([id]) => [id, info[id]]));
  files.set("data/said/all/index.json", JSON.stringify({ v, ...all, tapes: tapesOf(all.streams) }));
  files.set("data/said/index.json", JSON.stringify({ v, ...destiny, tapes: tapesOf(destiny.streams) }));
  files.set("data/said/streams.json", JSON.stringify({ v, streams: meta.map((s) => s.slice(0, 3)) }));
  return files;
}

/** The word index over these streams (meta rows, in this order), as shards under prefix + "i/". */
function index(files, prefix, meta, transcripts) {
  const post = new Map(); // word -> [keys], rising
  meta.forEach(([id], s) => {
    for (const line of transcripts.get(id).split("\n")) {
      const tab = line.indexOf("\t");
      if (tab < 1) continue;
      const minute = Math.floor(+line.slice(0, tab) / 60);
      if (minute >= MINUTES) continue;
      const key = s * MINUTES + minute;
      for (const w of tokens(line.slice(tab + 1))) {
        let list = post.get(w);
        if (!list) post.set(w, (list = []));
        if (list[list.length - 1] !== key) list.push(key);
      }
    }
  });
  const stop = [], shards = [];
  let shard = [], size = 0;
  const flush = () => { if (shard.length) { files.set(`${prefix}i/${shards.length}.txt`, shard.join("\n")); shards.push(shard[0].slice(0, shard[0].indexOf("\t"))); shard = []; size = 0; } };
  for (const w of [...post.keys()].sort()) {
    const list = post.get(w);
    if (list.length > STOP) { stop.push(w); continue; }
    let prev = 0, out = "";
    for (const k of list) { out += (out ? "," : "") + (k - prev).toString(36); prev = k; }
    const line = `${w}\t${out}`;
    if (size && size + line.length > SHARD) flush();
    shard.push(line); size += line.length + 1;
  }
  flush();
  return { streams: meta, shards, stop };
}

/** The same, reading data/transcripts and site/data/vods.json. */
export async function saidFilesFrom(transcriptsDir, vodsPath) {
  const vods = JSON.parse(await readFile(vodsPath, "utf8"));
  const names = await readdir(transcriptsDir).catch(() => []);
  const transcripts = new Map();
  for (const f of names) if (f.endsWith(".txt")) transcripts.set(f.slice(0, -4), await readFile(join(transcriptsDir, f), "utf8"));
  const tapes = JSON.parse(await readFile(join(transcriptsDir, "tapes.json"), "utf8").catch(() => "{}"));
  const edits = new Map(), dir = join(transcriptsDir, "edits");
  for (const f of await readdir(dir).catch(() => [])) if (f.endsWith(".txt")) edits.set(f.slice(0, -4), await readFile(join(dir, f), "utf8"));
  return saidFiles(vods, transcripts, tapes, edits);
}
