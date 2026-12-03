import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";

const base = "/dgg-dvr";

// Each page's script is a small entry that imports the code it shares with the other page. Without
// a hint the browser finds those imports only once the entry has arrived, a round trip later, so
// this lists them in the page itself (<link rel="modulepreload">), every static import down the tree.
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
      for (const file of (await readdir(out)).filter((f) => f.endsWith(".html"))) {
        let html = await readFile(join(out, file), "utf8");
        const entry = /<script type="module" src="([^"]+)"><\/script>/.exec(html);
        if (!entry) continue;
        const seen = new Set();
        await importsOf(entry[1], seen);
        seen.delete(entry[1]);
        const links = [...seen].map((p) => `<link rel="modulepreload" href="${p}">`).join("");
        html = html.replace(entry[0], links + entry[0]);
        await writeFile(join(out, file), html);
      }
    },
  },
};

// Served at https://strawwaffle.dev/dgg-dvr/ (GitHub Pages). site/ holds what is served as it
// is: the lists the updater writes (site/data), the favicon and the Kick userscript.
export default defineConfig({
  site: "https://strawwaffle.dev",
  base,
  publicDir: "site",
  build: { format: "file" },
  integrations: [modulePreload],
});
