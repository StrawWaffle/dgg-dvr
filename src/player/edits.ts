// The videos on Destiny's YouTube channel that were cut from his streams (data/edits.json, lib/cuts.ts): they play
// with the chat of the moments they show. A bar under the video says which stream it is at, with a key to go on
// in the whole stream from there; a stream's CHAPTERS list the videos made from it.
import { momentAt, editsFrom, type Edit, type Edits } from "../lib/cuts";
import { kickWatchUrl, watchUrl } from "../lib/links";
import { streamEnd, videoAt } from "../lib/sync";
import { cleanTitle, fmt } from "../lib/time";
import { stamp } from "../lib/zones";
import { $ } from "../ui/dom";
import { go } from "../ui/nav";
import { now, state } from "./state";

let loading: Promise<Edits> | null = null, edits: Edits = {};
export function loadEdits(): Promise<Edits> {
  loading ??= fetch("data/edits.json").then((r) => (r.ok ? (r.json() as Promise<Edits>) : {})).catch(() => ({})).then((e) => (edits = e));
  return loading;
}
/** What's known of a video, if it was cut from streams. */
export const editOf = async (id: string): Promise<Edit | null> => (await loadEdits())[id] ?? null;

/** The stream a moment was in, and the way to that moment in it: one of the list's, or Kick's recording of a newer one. */
function streamAt(moment: number): { key: string; date: string; title: string; at: number; url: string } | null {
  const v = state.vods.find((x) => x.start <= moment && moment < streamEnd(x));
  if (v) { const at = Math.max(0, videoAt(v, 0, moment)); return { key: v.id, date: v.date, title: cleanTitle(v.title), at, url: watchUrl(v.id, at) }; }
  const r = state.kickRecs.find((x) => x[0] === "destiny" && x[1] <= moment && moment < x[2] && x[3] > Date.now() / 1000);
  return r ? { key: r[4], date: stamp(r[1]).slice(0, 10), title: r[5], at: moment - r[1], url: kickWatchUrl({ src: r[4], start: r[1], title: `destiny: ${r[5]}`, exp: r[3] }, moment - r[1]) } : null;
}

let drawn = "";
/** From tick(): the bar. */
export function editTick(t: number): void {
  const cuts = state.vod?.cuts, bar = $("cut-bar");
  if (!cuts) { if (!bar.hidden) { bar.hidden = true; drawn = ""; } return; }
  const s = streamAt(momentAt(cuts, t)), key = s ? `${s.key}|${Math.floor(s.at)}` : "none";
  if (key === drawn && !bar.hidden) return;
  drawn = key; bar.hidden = false;
  $("cut-bar-what").textContent = s ? `CUT FROM ${s.date}` : "CUT FROM A STREAM THAT ISN'T LISTED";
  $("cut-bar-title").textContent = s?.title ?? "";
  $("cut-bar-time").textContent = s ? fmt(s.at) : "";
  $("cut-bar-go").hidden = !s;
}

/** The rows after a stream's chapters: the videos cut from it. */
export function videoRows(): HTMLLIElement[] {
  const v = state.vod;
  if (!v || v.custom || !v.start) return [];
  const list = editsFrom(edits, v.start, v.start + v.duration);
  if (!list.length) return [];
  const head = document.createElement("li");
  head.className = "vids-h"; head.textContent = "VIDEOS CUT FROM THIS STREAM";
  return [head, ...list.map(({ id, edit, at }) => {
    const li = document.createElement("li"), a = document.createElement("a"), t = document.createElement("span"), x = document.createElement("span");
    li.className = "vid"; a.href = watchUrl(id);
    t.className = "t"; t.textContent = fmt(edit.d);
    x.className = "x"; x.textContent = edit.t;
    a.title = `Destiny's YouTube video, with this stream's chat. It starts from ${fmt(Math.max(0, videoAt({ start: v.start!, fixes: v.fixes, joins: v.joins }, 0, at)))} here`;
    a.append(t, x); a.onclick = (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); go(a.href); };
    li.append(a);
    return li;
  })];
}

export function initEdits(): void {
  $("cut-bar-go").onclick = () => { const c = state.vod?.cuts, s = c && streamAt(momentAt(c, now())); if (s) go(s.url); };
}
