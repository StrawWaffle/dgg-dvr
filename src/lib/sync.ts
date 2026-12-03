// Video time and chat time. A stream's chat is lined up with its upload from the stream's go-live
// time plus corrections measured per hour of video (cuts, dropped pieces), and the viewer's own
// offset (positive: chat later). Glorp keeps the same arithmetic (DvrTest checks the same numbers).

export interface Timed {
  start: number | null;
  fixes: [number, number][];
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

/** The unix time chat is at when the video is at t. */
export const wallAt = (vod: Timed, delay: number, t: number) => (vod.start ?? 0) + t + fixAt(vod.fixes, t) - delay;

/** The video time a chat message sent at ts shows (the inverse of wallAt; two rounds are plenty). */
export function videoAt(vod: Timed, delay: number, ts: number): number {
  const start = vod.start ?? 0;
  let t = ts - start + delay;
  t = ts - start - fixAt(vod.fixes, t) + delay;
  return t;
}

/** For one of Destiny's streams played from Kick's copy (which runs unbroken from go-live): the
 * upload's time t as the recording's time, and back. The upload's own cuts (its fixes) count. */
export function kickMap(vod: { start: number; duration: number; fixes: [number, number][] }, recStart: number) {
  return {
    inner: (t: number) => vod.start + t + fixAt(vod.fixes, t) - recStart,
    outer: (k: number) => {
      const w = recStart + k;
      let t = w - vod.start;
      t = w - vod.start - fixAt(vod.fixes, t);
      return w - vod.start - fixAt(vod.fixes, t);
    },
    duration: vod.duration,
  };
}
export type KickMap = ReturnType<typeof kickMap>;
