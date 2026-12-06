// A Stremio addon (also read by Nuvio) made of static files, so GitHub Pages can serve it:
//   https://strawwaffle.dev/dgg-dvr/stremio/manifest.json
// Stremio asks an addon for paths like catalog/<type>/<id>.json, meta/<type>/<id>.json and
// stream/<type>/<id>.json (https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md),
// so every answer is written ahead of time from the same lists the site reads. Live comes from
// site/data/live-now.json: the home server publishes a change, Pages rebuilds, the addon follows.
// No search (it would need a server); the streams catalog pages by 100 and filters by year.
// Ids hold no ":" so the files can be written on Windows too.
import { readFile } from "node:fs/promises";
import { kickFile, kickKey } from "./thumbs.mjs";

const SITE = "https://strawwaffle.dev/dgg-dvr";
const PAGE = 100;
const PREFIX = "dggdvr";
// The home server's redirect to Kick's live playlist (scripts/kick_live.py), when the build is told
// where it is (KICK_LIVE_URL, an Actions variable). Without it, live Kick plays Kick's growing
// recording, which stops where it caught up.
const KICK_LIVE = (process.env.KICK_LIVE_URL || "").replace(/\/$/, "");
const kickLive = (channel) => (KICK_LIVE ? { url: `${KICK_LIVE}/kick/${channel}.m3u8`, name: "Kick", title: "Live on Kick", description: "Live on Kick" } : null);
// Kick's recording so far, served as a live playlist: rewinds to the start where the player can seek in live streams.
const REWIND = "Kick with rewind (~25 s behind; seek back on phones and the web)";
const kickRewind = (channel) => (KICK_LIVE ? { url: `${KICK_LIVE}/kick/${channel}/rewind.m3u8`, name: "Kick", title: REWIND, description: REWIND } : null);
// The stream's current picture from Kick, through the same server (a static address; the picture changes).
const kickThumb = (channel) => (KICK_LIVE ? `${KICK_LIVE}/kick/${channel}.jpg` : undefined);
const LOGO = `${SITE}/icons/stremio-logo.png`;
// LWOD chapter kinds ("Watching: …") folded into a few genres; a stream's genres are its three biggest.
const KINDS = { watching: "Watching", chatting: "Chatting", "just chatting": "Chatting", "clicking links": "Clicking links",
  "talking w/": "Talking with", "convo w/": "Talking with", gaming: "Gaming", '"gaming"': "Gaming", reading: "Reading",
  research: "Research", event: "Events", events: "Events", "call-ins": "Call-ins", "viewer call-ins": "Call-ins",
  "tech support": "Tech support", debate: "Debate", irl: "IRL" };
const ytPoster = (id) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`;
const ytBackground = (id) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`;

const clock = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.floor(s % 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};
const runtime = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.round(s / 60)}m`);
const isoDay = (unix) => new Date(unix * 1000).toISOString().slice(0, 10);
const kickPoster = (thumb) => {
  const file = kickFile(kickKey(thumb));
  return file ? `${SITE}/data/kick-thumbs/${file}` : thumb || undefined;
};
const kickWatch = (r) => `${SITE}/watch.html?${new URLSearchParams({ kick: r.src, start: String(r.start), title: r.title.slice(0, 200), exp: String(r.exp) })}`;

/** A Kick recording of Destiny's that began within 15 minutes of the upload's stream. */
function kickCopyOf(v, kick) {
  if (!v.start) return null;
  return kick.find((r) => Math.abs(r.start - v.start) < 900) ?? null;
}

function genresOf(v) {
  const time = new Map(), ch = v.chapters || [];
  ch.forEach(([t, name], i) => {
    const kind = KINDS[name.split(":")[0].trim().toLowerCase()];
    if (kind) time.set(kind, (time.get(kind) || 0) + ((ch[i + 1]?.[0] ?? v.duration ?? t) - t));
  });
  return [...time].filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
}
// "2026-12-05 destiny bing chilling!" -> "bing chilling!" (the date has its own field).
const titleOf = (v) => v.title.replace(/^\d{4}-\d\d-\d\d\s+(destiny\s+)?/i, "") || v.title;

function streamMeta(v) {
  const chapters = (v.chapters || []).map(([t, name]) => `${clock(t)} ${name}`).join("\n");
  return {
    id: `${PREFIX}.yt.${v.id}`, type: "movie", name: titleOf(v), logo: LOGO,
    poster: ytPoster(v.id), posterShape: "landscape", background: ytBackground(v.id),
    releaseInfo: v.date, genres: genresOf(v), released: `${v.date}T00:00:00.000Z`,
    runtime: v.duration ? runtime(v.duration) : undefined,
    description: chapters ? `Chapters (LWOD):\n${chapters}` : "Destiny's stream, uploaded by OmniBased.",
  };
}

function kickMeta(r) {
  return {
    id: `${PREFIX}.kick.${r.start}`, type: "movie", name: r.title, logo: LOGO,
    poster: kickPoster(r.thumb), posterShape: "landscape", background: kickPoster(r.thumb),
    releaseInfo: isoDay(r.start), released: new Date(r.start * 1000).toISOString(),
    runtime: r.end ? runtime(r.end - r.start) : undefined,
    description: `Kick's recording of Destiny's stream. Kick deletes it on ${isoDay(r.exp)}.`,
  };
}

const kickStream = (r, label) => ({ url: r.src, name: "Kick", title: label, description: label });
const chatLink = (url) => ({ externalUrl: url, name: "DGG DVR", title: "With destiny.gg chat (opens the site)", description: "With destiny.gg chat (opens the site)" });

/** Map of path (under stremio/) -> JSON text. */
export function stremioFiles(vods, kickRows, live) {
  const files = new Map();
  const put = (path, obj) => files.set(`stremio/${path}`, JSON.stringify(obj));
  const kick = kickRows.filter((r) => r[0] === "destiny")
    .map(([, start, end, exp, src, title, thumb]) => ({ start, end, exp, src, title, thumb }))
    .sort((a, b) => b.start - a.start);
  const newest = [...vods].sort((a, b) => (b.start || 0) - (a.start || 0) || b.date.localeCompare(a.date));
  const years = [...new Set(newest.map((v) => v.date.slice(0, 4)))];

  // Live: Destiny on YouTube (and Kick's recording so far), plus the Kick channels chat has up.
  const liveItems = [];
  if (live?.live && live.youtube) {
    const streams = [{ ytId: live.youtube, name: "YouTube", title: "Live on YouTube", description: "Live on YouTube" }];
    if (KICK_LIVE) streams.push(kickLive("destiny"));
    if (KICK_LIVE && live.kick_src) streams.push(kickRewind("destiny"));
    if (live.kick_src) streams.push(kickStream({ src: live.kick_src }, "Kick, from the start (stops where it caught up)"));
    liveItems.push({ meta: { id: `${PREFIX}.live.destiny`, type: "movie", name: `LIVE: ${live.title || "Destiny"}`, logo: LOGO,
      poster: kickThumb("destiny") || ytPoster(live.youtube), posterShape: "landscape", background: kickThumb("destiny") || ytBackground(live.youtube),
      description: `Live since ${new Date(live.start * 1000).toISOString().slice(11, 16)} UTC.` }, streams });
  }
  for (const e of live?.embeds || []) {
    if (!e.src || !e.channel) continue;
    liveItems.push({ meta: { id: `${PREFIX}.live.${e.channel}`, type: "movie", name: `LIVE: ${e.channel}: ${e.title || ""}`.trim(), logo: LOGO,
      poster: kickThumb(e.channel), background: kickThumb(e.channel), posterShape: "landscape", description: `On Kick, embedded in destiny.gg chat.` },
      streams: [kickLive(e.channel), kickRewind(e.channel), kickStream({ src: e.src }, `Kick (${e.channel}), from the start (stops where it caught up)`)].filter(Boolean) });
  }

  put("manifest.json", {
    id: "dev.strawwaffle.dgg-dvr", version: "0.2.0", name: "DGG DVR",
    description: "Destiny's streams: live, OmniBased's YouTube uploads with LWOD chapters, and Kick's recordings while Kick keeps them. Unofficial.",
    logo: `${SITE}/icons/icon-192.png`, resources: ["catalog", "meta", "stream"], types: ["movie"], idPrefixes: [PREFIX],
    catalogs: [
      { type: "movie", id: "dggdvr-live", name: "DGG Live" },
      { type: "movie", id: "dggdvr-streams", name: "DGG Streams", extra: [{ name: "genre", options: years }, { name: "skip" }], genres: years },
      { type: "movie", id: "dggdvr-kick", name: "DGG on Kick" },
    ],
    behaviorHints: { configurable: false },
  });

  put("catalog/movie/dggdvr-live.json", { metas: liveItems.map((i) => i.meta) });
  for (const i of liveItems) {
    put(`meta/movie/${i.meta.id}.json`, { meta: i.meta });
    put(`stream/movie/${i.meta.id}.json`, { streams: i.streams });
  }

  const card = (m) => ({ id: m.id, type: m.type, name: m.name, poster: m.poster, posterShape: m.posterShape, releaseInfo: m.releaseInfo,
    logo: m.logo, genres: m.genres, runtime: m.runtime, background: m.background, description: short(m.description) });
  // Catalog pages carry only the first chapters (all of them would make a page ~180 KB); the meta has the rest.
  const short = (d) => { const lines = d.split("\n"); return lines.length > 7 ? lines.slice(0, 7).join("\n") + "\n…" : d; };
  const pages = (name, list) => {
    for (let skip = 0; skip === 0 || skip < list.length; skip += PAGE) {
      const metas = list.slice(skip, skip + PAGE).map(card);
      put(`catalog/movie/dggdvr-streams${name ? "/" + name : ""}${skip ? (name ? "&" : "/") + "skip=" + skip : ""}.json`, { metas });
    }
  };
  const metas = newest.map(streamMeta);
  pages("", metas);
  for (const y of years) pages(`genre=${y}`, metas.filter((m) => m.releaseInfo.startsWith(y)));

  for (const v of newest) {
    const m = streamMeta(v);
    put(`meta/movie/${m.id}.json`, { meta: m });
    const streams = [{ ytId: v.id, name: "YouTube", title: "OmniBased upload", description: "OmniBased upload" }];
    const copy = kickCopyOf(v, kick);
    if (copy) streams.push(kickStream(copy, `Kick's recording (until ${isoDay(copy.exp)})`));
    streams.push(chatLink(`${SITE}/watch.html?v=${encodeURIComponent(v.id)}`));
    put(`stream/movie/${m.id}.json`, { streams });
  }

  put("catalog/movie/dggdvr-kick.json", { metas: kick.map((r) => card(kickMeta(r))) });
  for (const r of kick) {
    const m = kickMeta(r);
    put(`meta/movie/${m.id}.json`, { meta: m });
    put(`stream/movie/${m.id}.json`, { streams: [kickStream(r, `Kick's recording (until ${isoDay(r.exp)})`), chatLink(kickWatch(r))] });
  }
  return files;
}

export async function stremioFilesFrom(vodsPath, kickPath, livePath) {
  const read = async (p, empty) => JSON.parse(await readFile(p, "utf8").catch(() => empty));
  return stremioFiles(await read(vodsPath, "[]"), await read(kickPath, "[]"), await read(livePath, "null"));
}
