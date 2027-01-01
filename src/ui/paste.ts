// The paste box in both headers: a YouTube link or a Kick playlist opens in the player.
import { fetchNow } from "../lib/now";
import { kickWatchUrl, lookedUp, parseKickChannel, parseKickPage, parseVideoLink, recordingId, type LookedUp } from "../lib/links";
import type { KickRecord } from "../lib/types";
import { go } from "./nav";

export function pasteBox(form: HTMLFormElement, input: HTMLInputElement): void {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    // A Kick recording's playlist plays directly; a Kick VOD's page is looked up (openKick).
    if (/^https:\/\/stream\.kick\.com\/.+\.m3u8/.test(text)) { go(`watch.html?kick=${encodeURIComponent(text)}`); return; }
    const channel = parseKickChannel(text);
    const k = parseKickPage(text) ?? (channel ? { channel, id: LIVE, t: 0 } : null);
    if (k) { void openKick(k, form, input); return; }
    if (/^(https?:\/\/)?(www\.)?kick\.com\//.test(text)) { complain(input, "Paste a Kick channel that's live (kick.com/<channel>) or one of its VODs (kick.com/<channel>/videos/…)"); return; }
    const v = parseVideoLink(input.value);
    if (!v) { complain(input, "That doesn't look like a YouTube or Kick link"); return; }
    go(`watch.html?v=${encodeURIComponent(v.id)}${v.t ? "&t=" + encodeURIComponent(v.t) : ""}`);
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
}

const complain = (input: HTMLInputElement, why: string) => { input.setCustomValidity(why); input.reportValidity(); };

/** id: the VOD's, or "live": what the channel streams now. */
type KickPage = { channel: string; id: string; t: number };
const LIVE = "live";
/** Opens a Kick VOD by its page's link. Browsers can't read Kick's pages from here: the ones this site
 * lists it knows, ones looked up before the server kept, and any other it asks Kick for, for people
 * signed in (auth/src/app.ts). */
async function openKick(k: KickPage, form: HTMLFormElement, input: HTMLInputElement) {
  const said = input.value, keys = [...form.elements] as HTMLInputElement[];
  const busy = (on: boolean) => { input.value = on ? "ASKING KICK…" : said; keys.forEach((e) => (e.disabled = on)); };
  busy(true);
  const why = await kickPage(k);
  busy(false);
  if (!why) input.value = ""; else if (why === SIGN_IN) askSignIn(k); else complain(input, why);
}
/** Near the newest moment of a recording that began then; the player's bar goes the rest of the way. */
const liveAt = (start: number | null) => (start ? Math.max(0, Date.now() / 1000 - start - 30) : 0);
const SIGN_IN = "sign in";
/** Goes to the VOD; or why it can't. */
async function kickPage(k: KickPage): Promise<string | null> {
  const live = k.id === LIVE;
  if (live) { // the ones chat is watching are known already
    const d = await fetchNow().catch(() => null), e = d?.embeds?.find((x) => x.channel.toLowerCase() === k.channel && x.src);
    const own = k.channel === "destiny" && d?.live && d.kick_src ? { src: d.kick_src, start: d.kick_start ?? null, title: d.title ?? "" } : null;
    const hit = own ?? (e ? { src: e.src, start: e.start ?? null, title: e.title ?? "" } : null);
    if (hit) { go(kickWatchUrl({ ...hit, title: `${k.channel}: ${hit.title || "live"}`, live: true, channel: k.channel }, liveAt(hit.start))); return null; }
  }
  const listed = await fetch("data/kick-vods.json").then((r) => (r.ok ? (r.json() as Promise<KickRecord[]>) : [])).catch(() => [] as KickRecord[]);
  const rec = listed.find((x) => x[6]?.includes(`/videos/${k.id}/`));
  if (rec) { go(kickWatchUrl({ src: rec[4], start: rec[1], title: `${rec[0]}: ${rec[5]}`, exp: rec[3] }, k.t)); return null; }
  const r = await fetch(`/dgg-dvr/auth/api/kick-video/${k.channel}/${k.id}`, { credentials: "same-origin", cache: "no-store" }).catch(() => null);
  if (r?.status === 401) return SIGN_IN;
  if (r?.status === 404) return live ? `${k.channel} isn't live on Kick, or doesn't keep recordings` : "Kick doesn't have that video any more";
  if (r?.status === 429) return "That's a lot of Kick links for one hour. Try again later";
  const v = r?.ok ? ((await r.json().catch(() => null)) as LookedUp | null) : null;
  if (!v) return "Kick didn't answer. Try again in a minute";
  if (live) { go(kickWatchUrl({ src: v.src, start: v.start, title: `${v.channel}: ${v.title || "live"}`, live: true, channel: v.channel }, liveAt(v.start))); return null; }
  lookedUp.set(recordingId(v.src), v);
  go(kickWatchUrl({ src: v.src, start: v.start, title: `${v.channel}: ${v.title}`, exp: v.exp }, k.t));
  return null;
}
/** Signing in comes back to the page with the link still in hand (&kick-page=, below). */
function askSignIn(k: KickPage) {
  const d = document.createElement("dialog");
  d.className = "ask";
  d.innerHTML = `<form method="dialog"><h2>SIGN IN TO OPEN THIS</h2><p>This site doesn't list that stream, so it has to ask Kick for it. That's for people signed in with destiny.gg, a few an hour each.</p><div class="when-keys"><button type="button">CANCEL</button><button type="submit">SIGN IN WITH DESTINY.GG</button></div></form>`;
  d.querySelector("button")!.onclick = () => d.close();
  d.querySelector("form")!.onsubmit = () => { location.href = `/dgg-dvr/auth/login?next=${encodeURIComponent(`/dgg-dvr/?kick-page=${k.channel}_${k.id}_${Math.floor(k.t)}`)}`; };
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
}
/** From app.ts: back from signing in for a Kick VOD. */
export function afterSignIn(): void {
  const q = new URLSearchParams(location.search), m = /^([\w-]{1,30})_([0-9a-f-]{36}|live)_(\d+)$/.exec(q.get("kick-page") ?? "");
  if (!q.has("kick-page")) return;
  history.replaceState(history.state, "", location.pathname);
  if (m) void kickPage({ channel: m[1]!, id: m[2]!, t: +m[3]! }).then((why) => { if (why && why !== SIGN_IN) alertNote(why); });
}
function alertNote(text: string) {
  const d = document.createElement("dialog");
  d.className = "ask";
  const p = document.createElement("p"), f = document.createElement("form");
  p.textContent = text + "."; f.method = "dialog"; f.innerHTML = `<div class="when-keys"><button type="submit">OK</button></div>`;
  d.append(p, f); d.onclose = () => d.remove();
  document.body.append(d); d.showModal();
}
