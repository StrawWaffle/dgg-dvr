/// <reference types="astro/client" />

interface ImportMetaEnv {
  /** The YouTube Data API key, restricted to strawwaffle.dev/dgg-dvr (set in the Pages workflow). */
  readonly PUBLIC_YT_KEY?: string;
  /** YouTube's www-widgetapi.js as iframe_api named it at build time, or "" (astro.config.mjs). */
  readonly YT_WIDGET: string;
}
