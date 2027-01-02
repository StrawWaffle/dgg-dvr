// The lists in site/data, as the updater writes them (README: "Lists other apps read").
import type { FilmSpan } from "./films";
import type { ChatEvent } from "./events";
import type { Cut } from "./cuts";

/** data/vods.json: one of Destiny's streams. */
export interface VodRecord {
  id: string;
  title: string;
  date: string;
  /** Unix go-live time. */
  start: number;
  duration: number;
  /** How the start was found: "chat", "live" (rough, from !live), "screen", "kick". */
  source: string;
  /** [video time, seconds chat is off there], measured per hour of video. */
  fixes: [number, number][];
  /** A stream Kick saved in pieces, joined end to end in the upload: [video time of the join,
   * seconds of the stream missing there] (scripts/build_index.py). Glorp doesn't read it yet. */
  joins?: [number, number][];
  /** [video time, "Kind: text"]. The player's copy (data/chapters) can add where the chapter's row
   * is in the LWOD sheet as a third element, "<sheet id>/<tab gid>/<row>"; vods.json never has it. */
  chapters: Chapter[];
}

/** A chapter: [video time, "Kind: text", LWOD sheet row?] (VodRecord.chapters). */
export type Chapter = [t: number, label: string, row?: string];

/** data/embeds.json: [start, end, platform, name, rank?] (rank 0 or none: the most watched). */
export type EmbedRecord = [number, number, string, string, number?];

/** data/kick-vods.json: [channel, start, end, expires, playlist, title, thumbnail?]. */
export type KickRecord = [string, number, number, number, string, string, string?];

/** A Kick recording of Destiny's that covers a stream, while Kick keeps it. */
export interface DestinyRecording {
  start: number;
  end: number;
  expires: number;
  src: string;
  title: string;
  /** Every recording of the stream in order, this one first: more than one where Kick stopped
   * recording and started again, and the upload joins them (VodRecord.joins). */
  parts: { start: number; end: number; src: string }[];
}

/** A tape in the player: a stream from the list, a pasted YouTube video or a Kick recording. */
export interface Vod extends Omit<VodRecord, "start"> {
  start: number | null;
  custom?: boolean;
  /** A Kick recording's playlist. */
  kick?: string;
  /** Chat replay with no video (player/clock.ts): chat from start, for duration seconds. */
  clock?: boolean;
  /** That chat was during a film (lib/films.ts): where it starts in the replay. */
  film?: FilmSpan;
  /** A live stream: Kick's recording still being written (the player keeps reloading it), or a
   *  YouTube live stream. */
  live?: boolean;
  /** Chapters from the LWOD sheet as it's being written (player/live.ts): may still change. */
  draftChapters?: boolean;
  /** Just the video: no chat replay beside it, though its start may be known. */
  noChat?: boolean;
  /** Whose live stream (a Kick channel; "destiny" for his), for the caught-up toast's bigscreen link. */
  channel?: string;
  /** Cut from streams (lib/cuts.ts): start is then the first moment's, and the tape's clock runs straight on from it. */
  cuts?: Cut[];
  /** Where a custom tape's start came from: "kick", "kick-path", "youtube", "hand". */
  startFrom?: string;
  exp?: number | null;
  expGiven?: boolean;
  author?: string;
  /** Kick's copy of one of Destiny's streams, when that plays instead of the upload. */
  viaKick?: DestinyRecording | null;
  /** The embeds around a Kick recording that have Kick recordings of their own. */
  embeds?: { e: EmbedRecord; rec: KickRecord }[];
}

/** One chat message from vyneer's logs, or an event among them (lib/events.ts). */
export interface ChatMessage {
  ts: number;
  /** Its place among the messages of the same second. */
  n: number;
  nick: string;
  text: string;
  flairs: string[];
  event?: ChatEvent;
  /** A moderator pinned it over chat. */
  pinned?: boolean;
}
