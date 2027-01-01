import { pageZoom } from "./dom";

// Dot-matrix display and pixel icons, after the DGG Radio card in Glorp's userscript (same 5x7 font).
const FONT: Record<string, string> = {
  A: "01110100011000111111100011000110001", B: "11110100011000111110100011000111110", C: "01110100011000010000100001000101110",
  D: "11100100101000110001100011001011100", E: "11111100001000011110100001000011111", F: "11111100001000011110100001000010000",
  G: "01110100011000010111100011000101111", H: "10001100011000111111100011000110001", I: "01110001000010000100001000010001110",
  J: "00111000100001000010000101001001100", K: "10001100101010011000101001001010001", L: "10000100001000010000100001000011111",
  M: "10001110111010110101100011000110001", N: "10001100011100110101100111000110001", O: "01110100011000110001100011000101110",
  P: "11110100011000111110100001000010000", Q: "01110100011000110001101011001001101", R: "11110100011000111110101001001010001",
  S: "01111100001000001110000010000111110", T: "11111001000010000100001000010000100", U: "10001100011000110001100011000101110",
  V: "10001100011000110001100010101000100", W: "10001100011000110101101011010101010", X: "10001100010101000100010101000110001",
  Y: "10001100010101000100001000010000100", Z: "11111000010001000100010001000011111",
  0: "01110100011001110101110011000101110", 1: "00100011000010000100001000010001110", 2: "01110100010000100010001000100011111",
  3: "11111000100010000010000011000101110", 4: "00010001100101010010111110001000010", 5: "11111100001111000001000011000101110",
  6: "00110010001000011110100011000101110", 7: "11111000010001000100010000100001000", 8: "01110100011000101110100011000101110",
  9: "01110100011000101111000010001001100",
  " ": "00000000000000000000000000000000000", "-": "00000000000000011111000000000000000", "·": "00000000000000000100000000000000000",
  ".": "00000000000000000000000000110001100", ",": "00000000000000000000011000010001000", "!": "00100001000010000100001000000000100",
  "?": "01110100010000100010001000000000100", ":": "00000011000110000000011000110000000", ";": "00000011000110000000011000010001000",
  "'": "01100001000100000000000000000000000", '"': "01010010100101000000000000000000000", "(": "00010001000100001000010000010000010",
  ")": "01000001000001000010000100010001000", "[": "01110010000100001000010000100001110", "]": "01110000100001000010000100001001110",
  "{": "00010001000010001000001000010000010", "}": "01000001000010000010001000010001000", "<": "00010001000100010000010000010000010",
  ">": "01000001000001000001000100010001000", "&": "01100100101010001000101011001001101", "/": "00000000010001000100010001000000000",
  "\\": "00000100000100000100000100000100000", "+": "00000001000010011111001000010000000", "=": "00000000001111100000111110000000000",
  "_": "00000000000000000000000000000011111", "#": "01010010101111101010111110101001010", "@": "01110100010000101101101011010101110",
  "%": "11000110010001000100010001001100011", "*": "00000001001010101110101010010000000", "$": "00100011111010001110001011111000100",
  "~": "00000000000100010101000100000000000", "|": "00100001000010000100001000010000100", "^": "00100010101000100000000000000000000",
  "`": "01000001000001000000000000000000000",
};
const GLYPH_MISSING = "00000111111000110001100011111100000";
const FONT_ALIAS: Record<string, string> = { "–": "-", "—": "-", "−": "-", "‘": "'", "’": "'", "‚": ",", "“": '"', "”": '"',
  "…": "...", "×": "X", "•": "·", "ß": "SS", "Æ": "AE", "Œ": "OE", "Ø": "O", "Ł": "L" };

export const VFD = { lit: "#6ef2c9", dim: "#10241f", amber: "#ffc53d", amberDim: "#2a2210", mark: "#e6e8eb", markDim: "#1d1f22", head: "#ff4d4d", skip: "#24453c", fast: "#c9a640" };

/** Text as the display can show it: capitals, accents dropped, look-alike punctuation swapped. */
export function displayText(s: string): string {
  let t = String(s || "").toUpperCase();
  try { t = t.normalize("NFD").replace(/[̀-ͯ]/g, ""); } catch { /* kept as it is */ }
  return [...t.replace(/\s+/g, " ")].map((c) => FONT_ALIAS[c] || c).join("");
}

/** The text as columns, each a 7-bit number (bit 0 the top row), one dark column after each letter. */
export function strip(text: string): number[] {
  const cols: number[] = [];
  for (const c of displayText(text)) {
    const g = FONT[c] || GLYPH_MISSING;
    for (let x = 0; x < 5; x++) {
      let col = 0;
      for (let y = 0; y < 7; y++) if (g[y * 5 + x] === "1") col |= 1 << y;
      cols.push(col);
    }
    cols.push(0);
  }
  return cols;
}

/**
 * Round dots on a canvas sized to its box. paint(x, y) returns a colour per dot.
 * Returns how many columns fit, so callers can lay text out.
 */
export function paintDots(canvas: HTMLCanvasElement, rows: number, pitch: number, paint: (x: number, y: number) => string): number {
  const box = canvas.parentElement!.clientWidth;
  const cols = Math.max(1, Math.floor(box / pitch));
  const dpr = Math.max(1, Math.ceil((devicePixelRatio || 1) * pageZoom())); // sharp when the page is zoomed too
  if (canvas.width !== cols * pitch * dpr || canvas.height !== rows * pitch * dpr) {
    canvas.width = cols * pitch * dpr; canvas.height = rows * pitch * dpr;
    canvas.style.width = cols * pitch + "px"; canvas.style.height = rows * pitch + "px";
  }
  const g = canvas.getContext("2d")!, p = pitch * dpr, r = p * 0.38;
  g.clearRect(0, 0, canvas.width, canvas.height);
  const paths = new Map<string, Path2D>();
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      const color = paint(x, y);
      if (!paths.has(color)) paths.set(color, new Path2D());
      const path = paths.get(color)!, cx = x * p + p / 2, cy = y * p + p / 2;
      path.moveTo(cx + r, cy); path.arc(cx, cy, r, 0, 2 * Math.PI);
    }
  }
  for (const [color, path] of paths) { g.fillStyle = color; g.fill(path); }
  return cols;
}

const STEP = 90; // ms between scroll steps, one column each, as near as whole screen frames allow

/**
 * Paces the scroll on screen frames, as the DGG Radio card does: each column shows for the same
 * whole number of frames, the number nearest STEP at the screen's own frame time (learnt from the
 * frames, so 60, 120 or 144 Hz alike). A timer lands each step on the next frame after it, 5 then 6
 * frames apart at 60 Hz, which reads as an unsteady speed. After a stall (a busy page, a hidden
 * tab) it carries on rather than racing to catch up.
 */
class Pacer {
  last = 0; due = 0; frameMs = 1000 / 60;
  frame(now: number): boolean {
    const dt = this.last ? now - this.last : 0;
    this.last = now;
    if (dt > 0 && dt < 50) this.frameMs += (dt - this.frameMs) * 0.1; // a stall isn't the screen's rate
    this.due += dt;
    const every = Math.max(1, Math.round(STEP / this.frameMs)) * this.frameMs;
    if (this.due < every - this.frameMs / 2) return false; // half a frame early is the same frame
    this.due = this.due > 2 * every ? 0 : this.due - every;
    return true;
  }
  reset() { this.last = 0; this.due = 0; }
}

/** One line of dot-matrix text that scrolls only when it doesn't fit (and never with reduced motion). */
export class Matrix {
  text: string | null = null;
  lit: string = VFD.lit;
  cols: number[] = [];
  shown: number[] = [];
  off = 0;
  frame: number | null = null;
  pace = new Pacer();
  still = matchMedia("(prefers-reduced-motion: reduce)");
  constructor(public canvas: HTMLCanvasElement, public pitch: number, public align: "left" | "right" = "left") {
    new ResizeObserver(() => this.draw()).observe(canvas.parentElement!);
    this.still.addEventListener("change", () => this.draw());
    // Back on the tab: carry on (the frames stopped while it was hidden).
    document.addEventListener("visibilitychange", () => this.draw());
  }
  set(text: string, lit: string = VFD.lit) {
    if (text === this.text && lit === this.lit) return;
    if (text !== this.text) this.off = 0;
    this.text = text; this.lit = lit;
    this.cols = strip(text);
    this.draw();
  }
  draw() {
    const width = Math.floor(this.canvas.parentElement!.clientWidth / this.pitch);
    const long = this.cols.length - 1 > width;
    let shown = this.cols;
    if (long && this.still.matches) {
      const fit = Math.floor((width + 1) / 6);
      shown = strip([...displayText(this.text ?? "")].slice(0, Math.max(0, fit - 2)).join("") + "..");
    } else if (long) shown = this.cols.concat(strip("      "));
    this.shown = shown;
    const lead = !long && this.align === "right" ? width - (this.cols.length - 1) : 0;
    paintDots(this.canvas, 7, this.pitch, (x, y) => {
      const i = long && !this.still.matches ? (x + this.off) % shown.length : x - lead;
      return ((shown[i] ?? 0) >> y) & 1 ? this.lit || VFD.lit : VFD.dim;
    });
    // Runs while it's on screen; the ResizeObserver and visibilitychange start it again.
    const run = long && !this.still.matches && !document.hidden && this.canvas.offsetParent !== null;
    if (run && this.frame === null) { this.pace.reset(); this.frame = requestAnimationFrame((t) => this.step(t)); }
    else if (!run && this.frame !== null) { cancelAnimationFrame(this.frame); this.frame = null; }
  }
  step(now: number) {
    if (!this.pace.frame(now)) { this.frame = requestAnimationFrame((t) => this.step(t)); return; }
    this.frame = null;
    this.off = (this.off + 1) % Math.max(1, this.shown.length);
    this.draw(); // paints, and asks for the next frame while it still scrolls
  }
}

/** Pixel icons on a 12x12 grid (guest: 16x16) ("#" lit), as inline SVG drawn at whole multiples only. */
const ICONS: Record<string, string[]> = {
  play: ["", "  #", "  ##", "  ###", "  ####", "  #####", "  #####", "  ####", "  ###", "  ##", "  #", ""],
  pause: ["", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##", ""],
  back: ["", "", "    #    #", "   ##   ##", "  ###  ###", " #### ####", " #### ####", "  ###  ###", "   ##   ##", "    #    #", "", ""],
  fwd: ["", "", " #    #", " ##   ##", " ###  ###", " #### ####", " #### ####", " ###  ###", " ##   ##", " #    #", "", ""],
  link: ["", "", "   ####", "  #    #", "  #  ###### ", "  #  # #  #", "  #  # #  #", "   ###### #", "      #   #", "       ###", "", ""],
  prev: ["", "", "  #     #", "  #    ##", "  #   ###", "  #  ####", "  #  ####", "  #   ###", "  #    ##", "  #     #", "", ""],
  next: ["", "", "  #     #", "  ##    #", "  ###   #", "  ####  #", "  ####  #", "  ###   #", "  ##    #", "  #     #", "", ""],
  full: ["", " ####  ####", " #        #", " #        #", " #        #", "", "", " #        #", " #        #", " #        #", " ####  ####", ""],
  theatre: ["", "", "############", "#          #", "#          #", "#          #", "#          #", "#          #", "#          #", "############", "", ""],
  moon: ["", "     ###", "   ##", "  ##", "  #", "  #", "  #", "  ##", "   ##   #", "    #####", "", ""],
  minus: ["", "", "", "", "", "  ########", "  ########", "", "", "", "", ""],
  plus: ["", "", "     ##", "     ##", "     ##", "  ########", "  ########", "     ##", "     ##", "     ##", "", ""],
  left: ["", "", "       #", "      ##", "     ###", "    ####", "    ####", "     ###", "      ##", "       #", "", ""],
  right: ["", "", "   #", "   ##", "   ###", "   ####", "   ####", "   ###", "   ##", "   #", "", ""],
  camera: ["", "", "    ###", " ##########", " #        #", " #   ##   #", " #  #  #  #", " #  #  #  #", " #   ##   #", " #        #", " ##########", ""],
  pip: ["", "", "############", "#          #", "#          #", "#    ##### #", "#    ##### #", "#    ##### #", "#          #", "############", "", ""],
  scissors: ["", " ##     #", "#  #   #", "#  #  #", " ####", "    ##", " ####", "#  #  #", "#  #   #", " ##     #", "", ""],
  nuke: ["", "  ##    ##", " ####  ####", " ####  ####", "#####  #####", "", "     ##", "     ##", "    ####", "   ######", "   ######", "    ####"],
  poll: ["", "", "  ##", "  ##", "  ##  ##", "  ##  ##", "  ##  ##", "  ##  ##  ##", "  ##  ##  ##", "  ##  ##  ##", "", ""],
  guest: ["", "", "   ####    ###", "  ######  #   #", "  ######      #", "  ######     #", "   ####     #", "            #", "", "  ######    #", " ########", "##########", "##########", "##########", "", ""],
  clock: ["    ####", "  ##    ##", " #        #", " #   #    #", "#    #     #", "#    #     #", "#    ####  #", "#          #", " #        #", " #        #", "  ##    ##", "    ####"],
  pop: ["", "      #####", "         ##", "        # #", " ####  #  #", " #    #", " #   #", " #", " #       #", " #       #", " #########", ""],
  load: ["", "", "    ####", "   #    #", "  #      ", "  #      ", "  #    ###", "  #     #", "   #    #", "    ####", "", ""],
};
export function icon(name: string, size = 12): string {
  let d = "";
  const n = ICONS[name]!.length;
  ICONS[name]!.forEach((row, y) => [...row].forEach((c, x) => { if (c === "#") d += `M${x} ${y}h1v1h-1z`; }));
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${n} ${n}" fill="currentColor" shape-rendering="crispEdges" aria-hidden="true"><path d="${d}"/></svg>`;
}
