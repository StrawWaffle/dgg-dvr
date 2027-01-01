// A pasted video (any YouTube video, or a Kick recording): its title and length come from the
// player once it has them, its start time from the link, YouTube's API, or the viewer.
import { pad2 } from "../lib/time";
import { prefZone, stamp, zoneName, zoneParts, zoneTime } from "../lib/zones";
import { $ } from "../ui/dom";
import { now, state, vod } from "./state";
import { beginChat } from "./chat";
import { resetHeat } from "./heat";
import { status } from "./deck";
import { inRoom } from "./room";
import { setAddress, shareUrl } from "./main";

export function fillPasted(t: number): void {
  const v = vod(), p = state.player!;
  const d = p.getDuration && p.getDuration();
  if (!d) { setTimeout(() => state.vod === v && fillPasted(t), 400); return; }
  const data = p.getVideoData ? p.getVideoData() : {};
  v.duration = Math.floor(d); v.title = data.title || v.id; v.author = data.author || "";
  // A live stream opens at its live edge whatever the link says: go back to the asked moment.
  if (t > 0 && Math.abs((p.getCurrentTime?.() || 0) - t) > 30) p.seekTo(t, true);
  const o = $("vod").querySelector(`option[value="${CSS.escape(v.id)}"]`);
  if (o) o.textContent = `${v.kick ? "Kick" : "Pasted"}: ${v.title}`;
  if (v.start) { beginChat(t); return; }
  resetHeat();
  void lookupStart(v.id).then((start) => {
    if (state.vod !== v) return;
    if (!start) { status(); if (!inRoom()) askStart(); return; } // in a room, SET under the video asks: a plain video has no chat to replay
    v.start = start; v.startFrom = "youtube";
    setAddress(shareUrl(now() || t || 0, state.focus));
    beginChat(now() || t || 0);
  });
}

// When a pasted YouTube livestream went live, from the YouTube Data API (key restricted to this
// site, put in at deploy). Remembered per browser; shared links carry it as &start= anyway.
async function lookupStart(id: string): Promise<number | null> {
  const key = `dvr:yt:${id}`;
  try { const hit = JSON.parse(localStorage.getItem(key) || "null"); if (hit) return hit.start; } catch { /* no storage */ }
  const api = import.meta.env.PUBLIC_YT_KEY;
  if (!api) return null;
  try {
    // The key is restricted to strawwaffle.dev/dgg-dvr/*, so the full page address must go as referrer
    // (by default browsers send only the origin to other sites).
    const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(id)}&key=${api}`,
      { referrerPolicy: "no-referrer-when-downgrade" });
    if (!r.ok) return null; // quota used up or blocked: the viewer types it instead
    const live = (await r.json()).items?.[0]?.liveStreamingDetails;
    const start = live && live.actualStartTime ? Math.floor(Date.parse(live.actualStartTime) / 1000) : null;
    if (start) try { localStorage.setItem(key, JSON.stringify({ start })); } catch { /* fine */ }
    return start;
  } catch { return null; }
}

/** Asks when the pasted stream went live, in the viewer's time zone. */
export function askStart(): void {
  const v = vod(), dlg = $<HTMLDialogElement>("when"), at = $<HTMLInputElement>("when-at");
  const omni = /omnibased/i.test(v.author || "") || /^\d{4}[- ]\d\d[- ]\d\d\s+destiny\b/i.test(v.title); // OmniBased titles: "2026-12-01 destiny …"
  const titled = /^(\d{4})[- ](\d\d)[- ](\d\d)/.exec(v.title);
  $("when-note").textContent = omni
    ? "This OmniBased upload isn't in the guide yet, and its upload time is hours after the stream. The stream's date is in its title; enter when it went live."
    : "DGG DVR doesn't know when this stream went live. YouTube shows the date under the video (\"Streamed live on …\"). Enter the time it started; the DELAY buttons fine-tune it after.";
  $("when-tz").textContent = `Time zone: ${zoneName(prefZone())}${prefZone() ? " (picked on the guide)" : ""}`;
  if (v.start) { const p = zoneParts(v.start, prefZone()); at.value = `${stamp(v.start).replace(" ", "T")}:${pad2(p.s)}`; }
  else if (titled) at.value = `${titled[1]}-${titled[2]}-${titled[3]}T12:00:00`;
  dlg.showModal();
  at.focus();
}

export function initPasted(): void {
  $("when-cancel").onclick = () => $<HTMLDialogElement>("when").close();
  $("when-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?/.exec($<HTMLInputElement>("when-at").value);
    if (!m) return;
    $<HTMLDialogElement>("when").close();
    const v = vod();
    v.start = zoneTime(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] || 0), prefZone()); // read in the chosen zone
    v.startFrom = "hand";
    const t = now();
    setAddress(shareUrl(t, null));
    beginChat(t);
  });
}
