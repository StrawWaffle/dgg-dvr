// DAYLIGHT and NIGHT: the site's two looks, picked AUTO (the device's own light or dark setting),
// DAY or NIGHT, remembered in this browser. The page's head (Shell.astro) sets <html data-theme>
// before the first paint the same way, so nothing flashes; this keeps it up to date, gives the
// dot-matrix display its LCD colours in daylight, and makes the three-way switch.
import { VFD } from "./display";
import { store, storedText } from "./dom";

export type Theme = "auto" | "day" | "night";
const KEY = "dvr:theme";
const light = matchMedia("(prefers-color-scheme: light)");
// The display: glowing dots on glass at night; in daylight a reflective LCD, dark segments with
// faint ghost segments where the unlit ones are.
const NIGHT = { ...VFD };
const DAY = { lit: "#18251a", dim: "#a7b38f", amber: "#6e3504", amberDim: "#a7b38f", mark: "#18251a", markDim: "#a7b38f", head: "#b3261e", skip: "#7f8d6c", fast: "#7a5a12" };
const BAR = { day: "#e8e3d6", night: "#0e0f10" };
const switches: HTMLElement[] = [];

export const themePref = (): Theme => { const t = storedText(KEY, "auto"); return t === "day" || t === "night" ? t : "auto"; };
const resolved = (t: Theme) => (t === "auto" ? (light.matches ? "day" : "night") : t);

function apply() {
  const t = themePref(), now = resolved(t);
  document.documentElement.dataset.theme = now;
  Object.assign(VFD, now === "day" ? DAY : NIGHT); // the display and strip pick it up on their next draw
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BAR[now]);
  for (const s of switches) for (const b of s.querySelectorAll<HTMLElement>("button")) b.setAttribute("aria-pressed", String(b.dataset.theme === t));
}

export function setTheme(t: Theme): void { store(KEY, t); apply(); }

let started = false;
export function initTheme(): void {
  if (started) return;
  started = true;
  light.addEventListener("change", () => { if (themePref() === "auto") apply(); });
  addEventListener("storage", (e) => { if (e.key === KEY) apply(); }); // another tab switched
  apply();
}

/** The three-way switch: AUTO · DAY · NIGHT. */
export function themeSwitch(): HTMLElement {
  initTheme();
  const g = document.createElement("div");
  g.className = "seg theme-switch"; g.setAttribute("role", "group"); g.setAttribute("aria-label", "Theme");
  for (const [k, label, title] of [["auto", "AUTO", "As your device: light or dark"], ["day", "DAY", "Daylight: light"], ["night", "NIGHT", "Night: dark"]] as const) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.theme = k; b.textContent = label; b.title = title;
    b.onclick = () => setTheme(k);
    g.append(b);
  }
  switches.push(g);
  apply();
  return g;
}
