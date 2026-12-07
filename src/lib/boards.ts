// YouTube's preview sprite sheets ("storyboards"), as the build writes them per bucket in
// data/boards/<n>.json (scripts/site-data.mjs boardOf, from scripts/storyboards.py).

/** [sheet URL with $M for the sheet number, tile width, tile height, frames, columns, rows, ms per frame]. */
export type Board = [url: string, w: number, h: number, count: number, cols: number, rows: number, ms: number];

/** The tile showing second s of a video `duration` long. */
export function boardFrame([url, w, h, count, cols, rows, ms]: Board, s: number, duration: number): { url: string; x: number; y: number; w: number; h: number } | null {
  if (!(s >= 0) || !count || !cols || !rows) return null;
  const step = ms > 0 ? ms / 1000 : duration / count; // ms 0: frames spread over the whole video
  const f = Math.min(count - 1, Math.floor(s / step)), per = cols * rows, n = f % per;
  return { url: url.replace("$M", String(Math.floor(f / per))), x: (n % cols) * w, y: Math.floor(n / cols) * h, w, h };
}
