import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import { tapeFilesFrom } from "./scripts/site-data.mjs";
import { saidFilesFrom } from "./scripts/said.mjs";
import { stremioFilesFrom } from "./scripts/stremio.mjs";
import { kickDir, kickPictures, thumbHashes } from "./scripts/thumbs.mjs";

const base = "/dgg-dvr";

// Each page's script is a small entry that imports the code it shares with the other page. Without
// a hint the browser finds those imports only once the entry has arrived, a round trip later, so
// this lists them in the page itself (<link rel="modulepreload">), every static import down the tree.
// The two fonts' Latin files are named too, so they load beside the stylesheet, not after it.
const modulePreload = {
  name: "module-preload",
  hooks: {
    "astro:build:done": async ({ dir }) => {
      const out = fileURLToPath(dir);
      const importsOf = async (path, seen) => {
        if (seen.has(path)) return;
        seen.add(path);
        const code = await readFile(join(out, path.slice(base.length)), "utf8");
        for (const m of code.matchAll(/(?:^|[;}\s])(?:import|export)\s*(?:[^"'()]*?from\s*)?["'](\.\/[^"']+\.js)["']/g))
          await importsOf(path.replace(/[^/]+$/, "") + m[1].slice(2), seen);
      };
      const fonts = (await readdir(join(out, "_astro"))).filter((f) => /^(?!roboto).*-latin-400-normal\.[\w-]+\.woff2$/.test(f))
        .map((f) => `<link rel="preload" href="${base}/_astro/${f}" as="font" type="font/woff2" crossorigin>`).join("");
      for (const file of (await readdir(out)).filter((f) => f.endsWith(".html"))) {
        let html = await readFile(join(out, file), "utf8");
        const entry = /<script type="module" src="([^"]+)"><\/script>/.exec(html);
        if (!entry) continue;
        const seen = new Set();
        await importsOf(entry[1], seen);
        seen.delete(entry[1]);
        const links = [...seen].map((p) => `<link rel="modulepreload" href="${p}">`).join("");
        html = html.replace(entry[0], fonts + links + entry[0]);
        await writeFile(join(out, file), html);
      }
    },
  },
};

// Made from the lists at build time, and answered from memory by `astro dev`: the player's lighter
// copy of the stream list (scripts/site-data.mjs), the thumbnails' ThumbHashes and the small copies
// of Kick's thumbnails (scripts/thumbs.mjs), and the transcript search's files (scripts/said.mjs).
const vodsJson = fileURLToPath(new URL("./site/data/vods.json", import.meta.url));
const transcriptsDir = fileURLToPath(new URL("./data/transcripts", import.meta.url));
let devSaid = null; // made once, on the first request for it
const writeAll = async (out, files) => {
  for (const [path, text] of files) { await mkdir(dirname(join(out, path)), { recursive: true }); await writeFile(join(out, path), text); }
};
const kickJson = fileURLToPath(new URL("./site/data/kick-vods.json", import.meta.url));
const liveJson = fileURLToPath(new URL("./site/data/live-now.json", import.meta.url));
const stremio = () => stremioFilesFrom(vodsJson, kickJson, liveJson);
const thumbsCache = process.env.THUMBS_CACHE || fileURLToPath(new URL("./node_modules/.cache/dgg-dvr/thumbs.json", import.meta.url));
const thumbs = async (log) => thumbHashes(
  JSON.parse(await readFile(vodsJson, "utf8")), JSON.parse(await readFile(kickJson, "utf8").catch(() => "[]")), thumbsCache, log);
const siteData = {
  name: "site-data",
  hooks: {
    "astro:server:setup": ({ server }) => {
      server.middlewares.use(async (req, res, next) => {
        const path = (req.originalUrl || req.url || "").split("?")[0].slice(base.length + 1); // Astro takes the base off req.url
        const pic = /^data\/kick-thumbs\/([0-9a-f-]{36}\.webp)$/.exec(path);
        if (pic) {
          const img = await readFile(join(kickDir(thumbsCache), pic[1])).catch(() => null);
          if (!img) return next();
          res.setHeader("Content-Type", "image/webp");
          res.end(img);
          return;
        }
        if (path.startsWith("stremio/")) {
          const text = (await stremio()).get(decodeURIComponent(path));
          if (text === undefined) return next();
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Access-Control-Allow-Origin", "*");
          res.end(text);
          return;
        }
        if (path.startsWith("data/said/")) {
          devSaid ??= saidFilesFrom(transcriptsDir, vodsJson);
          const text = (await devSaid).get(path);
          if (text === undefined) return next();
          res.setHeader("Content-Type", path.endsWith(".json") ? "application/json" : "text/plain; charset=utf-8");
          res.end(text);
          return;
        }
        if (!/^data\/(tapes|thumbs|(chapters|boards)\/\d+)\.json$/.test(path)) return next();
        const text = path === "data/thumbs.json" ? JSON.stringify(await thumbs(console.log)) : (await tapeFilesFrom(vodsJson)).get(path);
        if (text === undefined) return next();
        res.setHeader("Content-Type", "application/json");
        res.end(text);
      });
    },
    "astro:build:done": async ({ dir, logger }) => {
      const out = fileURLToPath(dir);
      await mkdir(join(out, "data", "chapters"), { recursive: true });
      await mkdir(join(out, "data", "boards"), { recursive: true });
      for (const [path, text] of await tapeFilesFrom(vodsJson)) await writeFile(join(out, path), text);
      const said = await saidFilesFrom(transcriptsDir, vodsJson);
      await writeAll(out, said);
      logger.info(`transcript search: ${said.size} files`);
      const addon = await stremio();
      await writeAll(out, addon);
      logger.info(`stremio addon: ${addon.size} files`);
      const hashes = await thumbs((m) => logger.info(m));
      await writeFile(join(out, "data", "thumbs.json"), JSON.stringify(hashes));
      await mkdir(join(out, "data", "kick-thumbs"), { recursive: true });
      for (const [name, from] of await kickPictures(hashes, thumbsCache)) await copyFile(from, join(out, "data", "kick-thumbs", name));
      // data/version.json: what an open overview checks every few minutes (src/guide/guide.ts). "data"
      // changes with the lists it reads, "code" with the code and styles (their names carry their hash).
      const hash = (parts) => { const h = createHash("sha256"); for (const p of parts) h.update(p).update("|"); return h.digest("hex").slice(0, 16); };
      const lists = ["tapes.json", "embeds.json", "kick-vods.json", "thumbs.json", "vods.json", "movies.json"];
      const data = hash(await Promise.all(lists.map((f) => readFile(join(out, "data", f)).catch(() => ""))));
      const code = hash((await readdir(join(out, "_astro"))).filter((f) => /\.(js|css)$/.test(f)).sort());
      await writeFile(join(out, "data", "version.json"), JSON.stringify({ data, code }));
      logger.info(`version: data ${data}, code ${code}`);
    },
  },
};

// YouTube's player script, found at build time. The player's frame comes from youtube-nocookie.com,
// but https://www.youtube.com/iframe_api, the usual way in, sets YouTube's cookies on every visit:
// it only names the current www-widgetapi.js (which sets none), so the page loads that directly.
// Without it (no network, or the address changed shape) the page falls back to iframe_api.
const ytWidget = await fetch("https://www.youtube.com/iframe_api", { signal: AbortSignal.timeout(10000) })
  .then((r) => (r.ok ? r.text() : ""))
  .then((js) => /var scriptUrl = '([^']+)'/.exec(js)?.[1].replaceAll("\\/", "/") ?? "")
  .then((u) => (/^https:\/\/www\.youtube\.com\/s\/player\/\w+\/www-widgetapi\.vflset\/www-widgetapi\.js$/.test(u) ? u : ""))
  .catch(() => "");
if (!ytWidget) console.warn("YouTube's widget script not found; the player loads iframe_api instead");

// Served at https://strawwaffle.dev/dgg-dvr/ (GitHub Pages). site/ holds what is served as it
// is: the lists the updater writes (site/data), the favicon and the old Kick userscript.
export default defineConfig({
  site: "https://strawwaffle.dev",
  base,
  publicDir: "site",
  build: { format: "file" },
  integrations: [siteData, modulePreload],
  vite: { define: { "import.meta.env.YT_WIDGET": JSON.stringify(ytWidget) } },
});
