// The paste box in both headers: a YouTube link or a Kick playlist opens in the player.
import { kickWatchUrl, parseKickPage, parseVideoLink } from "../lib/links";
import { HOME } from "../lib/now";
import { go } from "./nav";

export function pasteBox(form: HTMLFormElement, input: HTMLInputElement): void {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    // A Kick recording's playlist plays directly; a Kick page needs the userscript to find it.
    if (/^https:\/\/stream\.kick\.com\/.+\.m3u8/.test(text)) { go(`watch.html?kick=${encodeURIComponent(text)}`); return; }
    const k = parseKickPage(text);
    if (k) { void openKick(k, form, input); return; }
    if (/^(https?:\/\/)?(www\.)?kick\.com\//.test(text)) { complain(input, "Paste the link of a finished Kick VOD: kick.com/<channel>/videos/…"); return; }
    const v = parseVideoLink(input.value);
    if (!v) { complain(input, "That doesn't look like a YouTube or Kick link"); return; }
    go(`watch.html?v=${encodeURIComponent(v.id)}${v.t ? "&t=" + encodeURIComponent(v.t) : ""}`);
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
}

const complain = (input: HTMLInputElement, why: string) => { input.setCustomValidity(why); input.reportValidity(); };

/** A Kick VOD's page names its video, but browsers can't read it from here: the home server does
 * (scripts/kick_live.py), for a page at a time. Without an answer, the page on the userscript. */
async function openKick(k: { channel: string; id: string; t: number }, form: HTMLFormElement, input: HTMLInputElement) {
  const said = input.value, keys = [...form.elements] as HTMLInputElement[];
  input.value = "ASKING KICK…"; keys.forEach((e) => (e.disabled = true));
  const r = await fetch(`${HOME}/kick-video/${k.channel}/${k.id}`).catch(() => null);
  const v = r?.ok ? ((await r.json().catch(() => null)) as { src: string; start: number | null; title: string; channel: string; exp: number | null } | null) : null;
  keys.forEach((e) => (e.disabled = false)); input.value = v ? "" : said;
  if (v) go(kickWatchUrl({ src: v.src, start: v.start, title: `${v.channel}: ${v.title}`, exp: v.exp }, k.t));
  else if (r?.status === 404) complain(input, "Kick doesn't have that video any more");
  else if (r?.status === 429) complain(input, "A lot of Kick links were just opened. Try again in a few minutes");
  else location.href = "kick.html";
}
