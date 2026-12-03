import { defineConfig } from "astro/config";

// Served at https://strawwaffle.dev/dgg-dvr/ (GitHub Pages). site/ holds what is served as it
// is: the lists the updater writes (site/data), the favicon and the Kick userscript.
export default defineConfig({
  site: "https://strawwaffle.dev",
  base: "/dgg-dvr",
  publicDir: "site",
  build: { format: "file" },
});
