// The player's shared state: the tapes, the one playing, its player and its chat.
import type { ChatMessage, KickRecord, Vod, VodRecord } from "../lib/types";
import { videoAt, wallAt } from "../lib/sync";
import { filmTime } from "../lib/films";
import { fmt } from "../lib/time";

/** What the page asks of a player: YouTube's IFrame API, which KickPlayer answers too. */
export interface Player {
  getCurrentTime(): number;
  seekTo(s: number, allowSeekAhead?: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  /** YouTube's numbers: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued. */
  getPlayerState(): number;
  getDuration(): number;
  getPlaybackRate(): number;
  setPlaybackRate(r: number): void;
  getAvailablePlaybackRates(): number[];
  getVolume(): number;
  setVolume(n: number): void;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  getVideoData(): { title?: string; author?: string; isLive?: boolean };
  /** YouTube's own state, not in its documentation: what of a live stream can be reached, and the time of day it was filmed. */
  playerInfo?: { progressState?: { seekableStart?: number; seekableEnd?: number; duration?: number; loaded?: number; offset?: number }; mediaReferenceTime?: number };
  loadVideoById?(o: { videoId: string; startSeconds?: number }): void;
  /** YouTube's: takes its frame down. */
  destroy?(): void;
  /** Kick recordings only (kick.ts). */
  isKick?: boolean;
  /** Chat replay without a video (clock.ts). */
  isClock?: boolean;
}

export interface PlayerEvent<T = unknown> { data: T; target: Player }
export interface PlayerEvents {
  onReady?: (e: { target: Player }) => void;
  onStateChange?: (e: PlayerEvent<number>) => void;
  onPlaybackRateChange?: (e: PlayerEvent<number>) => void;
  onError?: (e: PlayerEvent<unknown>) => void;
}

declare global {
  interface Window {
    YT?: {
      loaded?: number;
      Player: new (el: string | HTMLElement, opts: { host?: string; videoId: string; playerVars?: Record<string, number | string>; events?: PlayerEvents }) => Player;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export const state = {
  vods: [] as VodRecord[],
  vod: null as Vod | null,
  player: null as Player | null,
  ready: false,
  /** Chat by 30-minute piece: loaded, or on its way. */
  pieces: new Map<number, ChatMessage[] | Promise<ChatMessage[]>>(),
  /** The chat time drawn up to; null: draw again from scratch. */
  last: null as number | null,
  /** The viewer's chat offset for this tape, seconds (positive: chat later). */
  delay: 0,
  /** A message to highlight ("<ts>-<nick>"), from a link or a search. */
  focus: null as string | null,
  /** Minutes of the tape where its transcript has the words searched for (SAID), for the activity strip. */
  said: { id: "", minutes: new Set<number>() },
  /** Messages per minute of video, for the activity strip. */
  minutes: [] as number[],
  loadGen: 0,
  /** Where the tape was opened, for chat before the player is ready. */
  openAt: 0,
  /** data/kick-vods.json */
  kickRecs: [] as KickRecord[],
};

/** The tape playing; callers know there is one. */
export const vod = () => state.vod!;
/** The player, ready. */
export const player = () => state.player!;
export const playing = () => state.ready && state.player!.getPlayerState() === 1;
/** The playing time, or where the tape opens before the player is ready. */
export const now = () => (state.ready ? state.player!.getCurrentTime() || 0 : state.openAt);

/** A YouTube stream that's live now: from where to where it can be watched (the end moves in steps of some
 * seconds), and how many seconds the player has ready after this one. (Its isAtLiveHead says yes up to ten seconds behind.)
 * Its seconds count from when it went live, the same for everybody. null: not live. */
export function onAir(): { from: number; to: number; ahead: number } | null {
  const p = state.player;
  if (!p || !state.ready || p.isKick || p.isClock || !p.getVideoData?.()?.isLive) return null;
  const s = p.playerInfo?.progressState, filmed = p.playerInfo?.mediaReferenceTime ?? 0, t = p.getCurrentTime();
  // After loading anew YouTube's end can be an hour too far: what's on was filmed at `filmed`, so live is at most that long ago.
  const to = Math.min(Math.max(s?.seekableEnd ?? 0, s?.duration ?? 0) || p.getDuration() || 0, filmed > 1e9 ? Math.max(t, t + Date.now() / 1000 - filmed) : Infinity);
  return to ? { from: s?.seekableStart ?? 0, to, ahead: s?.loaded ? s.loaded + (s.offset ?? 0) - t : 99 } : null;
}

/** A time on the tape as the player shows it: a film's replay counts from the film's start. */
export const shown = (s: number) => (vod().film ? filmTime(s - vod().film!.at) : fmt(s));

/** The unix time chat is at when the video is at t. */
export const wall = (t: number) => wallAt(vod(), state.delay, t);
/** The video time a message sent at ts shows. */
export const video = (ts: number) => videoAt(vod(), state.delay, ts);
