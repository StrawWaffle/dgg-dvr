// The miniplayer: on the overview, the tape playing keeps playing in a corner (a bar along the
// bottom on phones). Only CSS moves it there (style.css, html.mini): the video's element never
// moves in the page, so YouTube's frame and Kick's stream carry on undisturbed. Its bar has the
// title (back to the player), play and pause, and close.
import { $ } from "../ui/dom";
import { icon } from "../ui/display";
import { go } from "../ui/nav";
import { now, playing, state } from "./state";
import { closePlayer, shareUrl } from "./main";

let shownTitle = "", shownPlaying: boolean | null = null;

/** Called by the player's tick while the overview is the view. */
export function miniTick(): void {
  const v = state.vod;
  const title = v ? v.title || "Pasted video" : "";
  if (title !== shownTitle) { shownTitle = title; $("mini-title").textContent = title; $("mini-open").title = `${title} · back to the player (i)`; }
  $("player-view").classList.toggle("yt", !!state.player && !state.player.isKick); // its size rules (style.css)
  const on = playing();
  if (on !== shownPlaying) {
    shownPlaying = on;
    $("mini-play").innerHTML = icon(on ? "pause" : "play");
    $("mini-play").title = on ? "Pause" : "Play";
  }
}

export function initMini(): void {
  $("mini-open").onclick = () => { if (state.vod) go(shareUrl(now())); };
  $("mini-play").onclick = () => {
    if (!state.ready) return;
    if (playing()) state.player!.pauseVideo(); else state.player!.playVideo();
    shownPlaying = null; miniTick();
  };
  $("mini-close").textContent = "×";
  $("mini-close").onclick = () => {
    closePlayer();
    document.documentElement.classList.remove("mini");
    shownTitle = ""; shownPlaying = null;
  };
}
