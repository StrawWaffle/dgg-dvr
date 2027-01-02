// The tagging page's arithmetic, apart from the page so test/tag.test.ts can import it. Inlined into
// the page's module script ahead of tag-client.js.

/** Seconds as the sheet writes them, 04:22:41. */
export function clock(t) {
  t = Math.max(0, Math.floor(t + 1e-6));
  return [t / 3600, (t / 60) % 60, t % 60].map((x) => String(Math.floor(x)).padStart(2, "0")).join(":");
}

/** "4:22:41", "22:41" or "41" in seconds, or null. */
export function parseClock(s) {
  const p = s.trim().split(":");
  if (!p.length || p.length > 3 || !p.every((x) => /^\d{1,2}$/.test(x))) return null;
  return p.reduce((t, x) => t * 60 + Number(x), 0);
}

const PAUSE = 1.2, SILENCE = 3, LONG = 5, LONG_PAUSE = 0.5, MAX = 9; // seconds

/** Kick's captions have no punctuation, so lines are cut at pauses: at a SILENCE, at a PAUSE once there are four words, at a shorter one once a
 * line is LONG, and at MAX whatever. pieces: the server's lines in order, ~12.5 s of words each.
 * Returns [{ t, text, words: [[t, word]], rough }]; rough: no word times (a stream from before they were
 * kept), so the piece is one line and its words can't be told apart in time. */
export function phrases(pieces) {
  const out = [];
  let cur = null;
  for (const p of pieces) {
    if (!p.text) continue;
    const words = p.text.split(" ");
    if (!p.w) { out.push({ t: p.t, text: p.text, words: [[p.t, p.text]], rough: true }); cur = null; continue; }
    words.forEach((word, i) => {
      const t = p.t + p.w[i] / 10;
      if (cur) {
        const gap = t - cur.words[cur.words.length - 1][0], long = t - cur.t;
        if (gap >= SILENCE || (gap >= PAUSE && cur.words.length >= 4) || (long >= LONG && gap >= LONG_PAUSE) || long >= MAX) cur = null;
      }
      if (!cur) out.push(cur = { t, text: "", words: [], rough: false });
      cur.words.push([t, word]);
      cur.text += (cur.text ? " " : "") + word;
    });
  }
  return out;
}

/** Seconds from Kick's clock to the live YouTube video's. Both recordings begin within about 3 s of each
 * other, whatever the sites say: on 27 Dec 2026 their starts were 6 s apart one way, the recordings 1 s
 * the other. Only starts far apart mean one site really came later. */
export function startGap(kickStart, tubeStart) { const d = kickStart - tubeStart; return Math.abs(d) < 20 ? 0 : d; }

/** A cell as pasted text: one line, and quoted when it starts with a quote ('"Gaming"' is a subject). */
const pasted = (s) => { s = s.replace(/\s+/g, " ").trim(); return s.startsWith('"') ? `"${s.replaceAll('"', '""')}"` : s; };

/** Length: the next row's time less this one's, as the sheet has it (=C138-C137) but right in whichever
 * row it's pasted, and with no comma, which some sheets want as a semicolon. */
const LENGTH = '=INDIRECT("C"&ROW()+1)-INDIRECT("C"&ROW())';

/** The rows for one paste from the sheet's Timestamp column: time, Length's formula, subject, topic. */
export const rowsText = (rows) => rows.map((r) => `${clock(r.t)}\t${LENGTH}\t${pasted(r.subject)}\t${pasted(r.topic)}`).join("\n");

/** How two lists of keys differ in the middle: [same at the start, same at the end]. */
export function sameEnds(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0, j = 0;
  while (i < n && a[i] === b[i]) i++;
  while (j < n - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return [i, j];
}

/** What to say about this stream in the sheet, from /now.json (null: nothing known about it).
 * { warn, text, copy: a link to paste, cell: where } */
export function sheetNote(now, nowS) {
  if (!now || now.chapters_sheet === undefined || !now.chapters_checked) return null;
  const s = now.chapters_sheet, link = `https://youtu.be/${now.youtube}`, n = (now.chapters || []).length;
  const ago = Math.max(0, Math.round((nowS - now.chapters_checked) / 60));
  const read = `Sheet read ${ago < 1 ? "just now" : `${ago} min ago`}.`;
  if (now.live && ago >= 20) return { warn: true, text: `The sheet was last read ${ago} minutes ago, so what's shown from it here is old.` };
  if (!s) {
    return { warn: true, copy: now.live ? link : null,
      text: `This stream isn't in the sheet yet, so its chapters don't show in Glorp or DGG DVR. ${now.live ? "It's found by its live link" : "It's found by its link"}, or by the date and start time. ${read}` };
  }
  if (s.state === "placeholder") {
    return { warn: true, copy: now.live ? link : null, cell: `G${s.row}`,
      text: `The sheet's link for this stream is still ${s.link.replace(/^https?:\/\//, "")}. DGG DVR and Glorp matched it by date and time, but other sites may show no chapters. Put the ${now.live ? "live" : "video's"} link in G${s.row}. ${read}` };
  }
  return { warn: false, text: `${n} ${n === 1 ? "row" : "rows"} in the sheet. ${read}` };
}

/** Kick's recording of a stream, from the site's kick-vods.json ([channel, start, end, deleted at, playlist, ...]): its id is in the stream's. */
export function kickOf(stream, recordings, now) {
  const r = recordings.find((x) => stream.id === "kick-" + /\/([\w-]+)\/media\//.exec(x[4])?.[1]);
  return r && r[3] > now ? r[4] : null;
}

/** The YouTube upload with a stream in it, from the site's vods.json, and what to add to the recording's time: { id, shift }. An
 * upload can join several recordings, with seconds of the stream missing at each join ([time in the upload, seconds]). */
export function uploadOf(stream, vods) {
  if (!stream.start) return null;
  let best = null;
  for (const v of vods) {
    if (!v.start || !v.duration) continue;
    let at = stream.start - v.start; // the recording's start in the upload
    for (const [t, gone] of v.joins || []) if (at >= t + gone - 30) at -= gone;
    if (at < -60 || at > v.duration - 60) continue;
    if (!best || Math.abs(at) < Math.abs(best.shift)) best = { id: v.id, shift: at };
  }
  return best;
}
