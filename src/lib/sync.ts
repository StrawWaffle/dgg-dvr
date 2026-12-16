// Video time and chat time. A stream's chat is lined up with its upload from the stream's go-live
// time plus corrections measured per hour of video (cuts, dropped pieces), and the viewer's own
// offset (positive: chat later). Glorp keeps the same arithmetic (DvrTest checks the same numbers).

export interface Timed {
  start: number | null;
  fixes: [number, number][];
  /** Where the upload joins Kick's recordings of a stream that Kick saved in pieces (it stopped
   * recording and started again): [video time of the join, seconds of the stream missing there]. */
  joins?: [number, number][] | undefined;
}

/** The correction at video time t: the fixes, each the median of it and its neighbours, joined by straight lines. */
export function fixAt(fixes: [number, number][], t: number): number {
  if (!fixes.length) return 0;
  const sm = fixes.map((p, i) => {
    const near = [fixes[i - 1], p, fixes[i + 1]].filter((q): q is [number, number] => !!q).map((q) => q[1]).sort((a, b) => a - b);
    return [p[0], near[Math.floor(near.length / 2)]!] as const;
  });
  if (t <= sm[0]![0]) return sm[0]![1];
  for (let i = 1; i < sm.length; i++) {
    if (t <= sm[i]![0]) {
      const [t0, a] = sm[i - 1]!, [t1, b] = sm[i]!;
      return a + ((b - a) * (t - t0)) / (t1 - t0);
    }
  }
  return sm[sm.length - 1]![1];
}

/** The seconds of the stream missing from the video before video time t (its joins). */
export function gapsBefore(joins: [number, number][] | undefined, t: number): number {
  let s = 0;
  for (const [a, g] of joins ?? []) if (t >= a) s += g;
  return s;
}

/** All that's added to video time t to get the moment of the stream: the fixes and the joins. */
export const shiftAt = (vod: Timed, t: number) => fixAt(vod.fixes, t) + gapsBefore(vod.joins, t);

/** The unix time chat is at when the video is at t. */
export const wallAt = (vod: Timed, delay: number, t: number) => (vod.start ?? 0) + t + shiftAt(vod, t) - delay;

/** Video time from x, seconds since go-live on the stream's clock (the inverse of t + shiftAt).
 * A moment missing from the video (between two of Kick's recordings) shows where the video joins them. */
function toVideo(vod: Timed, x: number, rounds: number): number {
  let off = 0;
  for (const [a, g] of vod.joins ?? []) {
    const at = a + fixAt(vod.fixes, a) + off; // where the join is, on the stream's clock
    if (x < at) break;
    if (x < at + g) return a;
    off += g;
  }
  let t = x - off;
  for (let i = 0; i < rounds; i++) t = x - off - fixAt(vod.fixes, t);
  return t;
}

/** Seconds since go-live on the stream's clock at video time t, counting only the joins (the overview's clock). */
export const streamTime = (joins: [number, number][] | undefined, t: number) => t + gapsBefore(joins, t);
/** The inverse of streamTime: a moment missing from the video shows where the video joins the parts. */
export const joinedTime = (joins: [number, number][] | undefined, x: number) => toVideo({ start: 0, fixes: [], joins }, x, 0);
/** When a stream ended: its go-live plus its video and the pieces of it missing from the video. */
export const streamEnd = (v: { start: number; duration: number; joins?: [number, number][] | undefined }) => v.start + streamTime(v.joins, v.duration);

/** The video time a chat message sent at ts shows (the inverse of wallAt; two rounds are plenty). */
export function videoAt(vod: Timed, delay: number, ts: number): number {
  return toVideo(vod, ts - (vod.start ?? 0) + delay, 1);
}

/** For one of Destiny's streams played from Kick's copy (which runs unbroken from go-live, or in
 * parts where Kick stopped recording and started again): the upload's time t as a part and that
 * part's own time, and back. The upload's own cuts (its fixes) and joins count. */
export function kickMap(vod: { start: number; duration: number; fixes: [number, number][]; joins?: [number, number][] | undefined },
  parts: number | { start: number; end: number }[]) {
  const list = typeof parts === "number" ? [{ start: parts, end: Infinity }] : parts;
  const at = (t: number) => {
    const w = vod.start + t + shiftAt(vod, t);
    let i = list.findIndex((p) => w < p.end); // in a gap, or past a part's end: the next part's start
    if (i < 0) i = list.length - 1;
    return { i, k: Math.max(0, w - list[i]!.start) };
  };
  return {
    at,
    /** Upload time t in the first part's own time (a single recording's). */
    inner: (t: number) => vod.start + t + shiftAt(vod, t) - list[0]!.start,
    /** Time k of part i as upload time. */
    outer: (k: number, i = 0) => toVideo(vod, list[i]!.start + k - vod.start, 2),
    duration: vod.duration,
    parts: list.length,
  };
}
export type KickMap = ReturnType<typeof kickMap>;
