// A pasted video (any YouTube video, or a Kick recording): its title and length come from the
// player once it has them, its start time from the link, YouTube's API, or the viewer.
import { pad2 } from "../lib/time";
import { prefZone, stamp, zoneName, zoneParts, zoneTime } from "../lib/zones";
import { $ } from "../ui/dom";
import { now, onAir, state, vod } from "./state";
import { beginChat, noChat } from "./chat";
import { momentsGone } from "./moments";
import { showSide, sideShown } from "./chapters";
import { resetHeat } from "./heat";
import { status } from "./deck";
import { roomAsks } from "./room";
import { setAddress, shareUrl } from "./main";

export function fillPasted(t: number): void {
  const v = vod(), p = state.player!;
  const d = p.getDuration && p.getDuration();
  if (!d) { setTimeout(() => state.vod === v && fillPasted(t), 400); return; }
  const data = p.getVideoData ? p.getVideoData() : {};
  v.duration = Math.floor(d); v.title = data.title || v.id; v.author = data.author || "";
  status();
  // A live stream opens at its live edge whatever the link says: go back to the asked moment.
  if (t > 0 && Math.abs((p.getCurrentTime?.() || 0) - t) > 30) p.seekTo(t, true);
  const o = $("vod").querySelector(`option[value="${CSS.escape(v.id)}"]`);
  if (o) o.textContent = `${v.cuts ? "Video" : v.kick ? "Kick" : "Pasted"}: ${v.title}`;
  // Live now: YouTube's player knows the time of day of what it shows, so chat follows to the second.
  // One that has run for days is hardly a DGG stream: just the video, unless chat is asked for.
  const filmed = onAir() ? p.playerInfo?.mediaReferenceTime ?? 0 : 0;
  if (!v.start && filmed > 1e9) { v.start = Math.round(filmed - p.getCurrentTime()); v.startFrom = "youtube"; if (d > 2 * 86400) v.noChat = true; }
  if (v.noChat) { noChat(); setAddress(shareUrl(now() || t || 0, state.focus)); status(); return; }
  if (v.start) { beginChat(now() || t); return; }
  resetHeat();
  void lookupStart(v.id).then((start) => {
    if (state.vod !== v || v.start || v.noChat) return; // answered meanwhile, here or in the room
    if (!start) { status(); if (roomAsks()) askStart(); return; } // in a room, who has the remote answers for everyone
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
    : "If this was a stream, destiny.gg's chat from then can play beside it: enter when it went live (YouTube shows the date under the video, \"Streamed live on …\"). CHAT SYNC fine-tunes it after. Anything else plays fine without.";
  $("when-tz").textContent = `Time zone: ${zoneName(prefZone())}${prefZone() ? " (picked on the guide)" : ""}`;
  if (v.start) { const p = zoneParts(v.start, prefZone()); at.value = `${stamp(v.start).replace(" ", "T")}:${pad2(p.s)}`; }
  else if (titled) at.value = `${titled[1]}-${titled[2]}-${titled[3]}T12:00:00`;
  dlg.showModal();
  at.focus();
}

/** When it went live and whether chat plays beside it, as picked here or by the room. */
export function setChat(start: number | null, plain: boolean): void {
  const v = state.vod;
  if (!v || !v.custom || v.clock || (!!v.noChat === plain && (plain || !start || start === v.start))) return;
  $<HTMLDialogElement>("when").close();
  v.noChat = plain;
  if (start && start !== v.start) { v.start = start; v.startFrom = "hand"; }
  const t = state.ready ? now() : state.openAt;
  setAddress(shareUrl(t, null));
  momentsGone();
  if (plain) noChat(); else if (v.start) beginChat(t);
  status();
  if (sideShown() === "room") showSide("room"); // the replay's chat above the room's comes or goes
}

export function initPasted(): void {
  $("when-none").onclick = () => { $<HTMLDialogElement>("when").close(); setChat(null, true); };
  $("when-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?/.exec($<HTMLInputElement>("when-at").value);
    if (!m) return;
    $<HTMLDialogElement>("when").close();
    setChat(zoneTime(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] || 0), prefZone()), false); // read in the chosen zone
  });
}
