// Chat at a moment, without video: the clock key beside each paste box (and GO TO in the player's
// status line) opens a date and time picker; its moment opens destiny.gg chat from there in the
// player, with a clock where the video would be (player/clock.ts). Read in the zone picked on the
// overview.
import { clockUrl } from "../lib/links";
import { pad2 } from "../lib/time";
import { prefZone, stamp, zoneName, zoneParts, zoneTime } from "../lib/zones";
import { $ } from "./dom";
import { go } from "./nav";

let picked: ((u: number) => boolean) | null = null;

/** Opens the picker at the unix time at (now when not given). onPick: handles a moment itself
 *  (the player moving within its window) by returning true; otherwise the moment opens anew. */
export function chatAt(at?: number, onPick?: (u: number) => boolean): void {
  const dlg = $<HTMLDialogElement>("chat-at"), input = $<HTMLInputElement>("chat-at-when");
  const u = Math.floor(at ?? Date.now() / 1000);
  const p = zoneParts(u, prefZone());
  input.value = `${stamp(u).replace(" ", "T")}:${pad2(p.s)}`;
  input.max = stamp(Date.now() / 1000).replace(" ", "T");
  $("chat-at-tz").textContent = `Time zone: ${zoneName(prefZone())}${prefZone() ? " (picked on the guide)" : ""}`;
  picked = onPick ?? null;
  dlg.showModal();
  input.focus();
}

/** Wires the clock keys and the picker, once (app.ts). */
export function initChatAt(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>(".chat-at-key")) b.onclick = () => chatAt();
  $("chat-at-cancel").onclick = () => $<HTMLDialogElement>("chat-at").close();
  $("chat-at-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?/.exec($<HTMLInputElement>("chat-at-when").value);
    if (!m) return;
    const u = zoneTime(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] || 0), prefZone());
    $<HTMLDialogElement>("chat-at").close();
    if (picked?.(u)) return;
    go(clockUrl(u - 3600, 8 * 3600, u)); // from an hour before it to seven after
  });
}
