// The paste box in both headers: a YouTube link or a Kick playlist opens in the player.
import { parseVideoLink } from "../lib/links";
import { go } from "./nav";

export function pasteBox(form: HTMLFormElement, input: HTMLInputElement): void {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    // A Kick recording's playlist plays directly; a Kick page needs the userscript to find it.
    if (/^https:\/\/stream\.kick\.com\/.+\.m3u8/.test(text)) { go(`watch.html?kick=${encodeURIComponent(text)}`); return; }
    if (/^(https?:\/\/)?(www\.)?kick\.com\//.test(text)) { input.setCustomValidity("Kick pages can't be read from here: open the VOD on Kick and use the DGG DVR button (kick.user.js)"); input.reportValidity(); return; }
    const v = parseVideoLink(input.value);
    if (!v) { input.setCustomValidity("That doesn't look like a YouTube link"); input.reportValidity(); return; }
    go(`watch.html?v=${encodeURIComponent(v.id)}${v.t ? "&t=" + encodeURIComponent(v.t) : ""}`);
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
}
