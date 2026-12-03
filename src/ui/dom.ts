// Small DOM helpers both views use.

/** An element by id; the pages always have the ones asked for. */
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** How much the stylesheet scales the page up on wide windows (html { zoom }). Mouse positions and
 * getBoundingClientRect() come in screen pixels; widths and style values are in page pixels. */
export const pageZoom = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

/** JSON from localStorage, or the fallback when there's none or storage is off. */
export function stored<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v === null ? fallback : (JSON.parse(v) as T) ?? fallback; } catch { return fallback; }
}
/** A plain string from localStorage, or the fallback. */
export function storedText(key: string, fallback: string): string {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
/** Saves JSON (a string as it is) to localStorage; without storage nothing is kept. */
export function store(key: string, value: unknown): void {
  try { localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value)); } catch { /* storage off */ }
}
export function unstore(key: string): void {
  try { localStorage.removeItem(key); } catch { /* storage off */ }
}

/** Whether a key press belongs to a form field (or comes with a modifier) rather than the page. */
export const typing = (e: KeyboardEvent) => !!(e.target as Element | null)?.closest?.("select, input, textarea") || e.ctrlKey || e.metaKey || e.altKey;

/** Closes a popup menu on a click outside it or Escape. */
export function closeOnOutside(menu: HTMLElement, inside: string, onClose: () => void = () => {}) {
  document.addEventListener("click", (e) => {
    if (!menu.hidden && !(e.target as Element).closest(inside)) { menu.hidden = true; onClose(); }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { menu.hidden = true; onClose(); } });
}
