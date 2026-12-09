// Chat replay without a video: a clock stands in for the player. It answers what the page asks of a
// player (state.ts Player, as YouTube's and kick.ts's do), so chat, the deck, the activity strip and
// chat sync work as they do with a video. Where the video would be, the moment's date and time in
// the viewer's zone, large. Opens paused; a click on it (or space) plays.
import { pad2 } from "../lib/time";
import { prefZone, zoneName, zoneParts } from "../lib/zones";
import type { Player, PlayerEvents } from "./state";

const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export class ClockPlayer implements Player {
  readonly isClock = true;
  private base: number;
  private t0 = 0;
  private on = false;
  private started = false;
  private rate = 1;
  private vol = 100;
  private muted = false;
  private readonly el: HTMLElement;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly parts: { time: HTMLElement; date: HTMLElement; state: HTMLElement };
  private shown = "";

  /** start: the unix time at 0; at: where it opens, seconds from start. */
  constructor(id: string, private readonly o: { start: number; at: number; duration: number; title: string; events: PlayerEvents }) {
    this.base = Math.max(0, Math.min(o.at, o.duration));
    this.el = document.getElementById(id)!;
    this.el.classList.add("clock-face");
    this.el.innerHTML = `<div class="cf-kind">CHAT REPLAY · NO VIDEO</div><div class="cf-title"></div><div class="cf-time"></div><div class="cf-date"></div><div class="cf-state"></div>`;
    this.el.querySelector(".cf-title")!.textContent = o.title;
    this.parts = { time: this.el.querySelector(".cf-time")!, date: this.el.querySelector(".cf-date")!, state: this.el.querySelector(".cf-state")! };
    this.el.onclick = () => (this.on ? this.pauseVideo() : this.playVideo());
    this.timer = setInterval(() => this.draw(), 200);
    this.draw();
    setTimeout(() => o.events.onReady?.({ target: this }), 0);
  }

  private emit(s: number) { this.o.events.onStateChange?.({ data: s, target: this }); }
  private draw() {
    const t = this.getCurrentTime();
    if (this.on && t >= this.o.duration) { this.pauseVideo(); return; } // the end of the window: it stops there
    const p = zoneParts(this.o.start + t, prefZone());
    const zone = new Intl.DateTimeFormat("en-US", { timeZone: zoneName(prefZone()), timeZoneName: "short" })
      .formatToParts(new Date((this.o.start + t) * 1000)).find((x) => x.type === "timeZoneName")?.value ?? "";
    const time = `${pad2(p.h)}:${pad2(p.mi)}:${pad2(p.s)}`;
    const key = time + this.on + this.rate;
    if (key === this.shown) return;
    this.shown = key;
    this.parts.time.textContent = time;
    this.parts.date.textContent = `${DAYS[p.dow]} ${p.y}-${pad2(p.m)}-${pad2(p.d)} · ${zone}`;
    this.parts.state.textContent = this.on ? (this.rate !== 1 ? `${this.rate}×` : "") : "PAUSED · CLICK OR SPACE TO PLAY";
  }

  getCurrentTime(): number {
    const t = this.base + (this.on ? ((performance.now() - this.t0) / 1000) * this.rate : 0);
    return Math.min(t, this.o.duration);
  }
  seekTo(s: number): void {
    this.base = Math.max(0, Math.min(s, this.o.duration));
    this.t0 = performance.now();
    this.draw();
  }
  playVideo(): void {
    if (this.on) return;
    if (this.base >= this.o.duration) this.base = 0;
    this.on = true; this.started = true; this.t0 = performance.now();
    this.emit(1); this.draw();
  }
  pauseVideo(): void {
    if (!this.on) return;
    this.base = this.getCurrentTime(); this.on = false;
    this.emit(2); this.draw();
  }
  /** YouTube's numbers: 5 cued (not played yet), 1 playing, 2 paused. */
  getPlayerState(): number { return this.on ? 1 : this.started ? 2 : 5; }
  getDuration(): number { return this.o.duration; }
  getPlaybackRate(): number { return this.rate; }
  setPlaybackRate(r: number): void {
    this.base = this.getCurrentTime(); this.t0 = performance.now(); this.rate = r;
    this.o.events.onPlaybackRateChange?.({ data: r, target: this });
    this.draw();
  }
  getAvailablePlaybackRates(): number[] { return RATES; }
  // Nothing to hear: volume is kept only so the keys that set it have something to answer.
  getVolume(): number { return this.vol; }
  setVolume(n: number): void { this.vol = n; }
  mute(): void { this.muted = true; }
  unMute(): void { this.muted = false; }
  isMuted(): boolean { return this.muted; }
  getVideoData(): { title?: string; author?: string } { return { title: this.o.title, author: "Chat replay" }; }
  destroy(): void {
    clearInterval(this.timer);
    this.el.onclick = null;
    this.el.classList.remove("clock-face");
    this.el.textContent = "";
  }
}
