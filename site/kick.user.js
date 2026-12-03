// ==UserScript==
// @name         DGG DVR for Kick VODs
// @namespace    https://strawwaffle.dev/dgg-dvr/
// @version      0.2.1
// @description  Adds a DGG DVR button to Kick VOD pages: the VOD opens in DGG DVR with destiny.gg chat replayed beside it.
// @match        https://kick.com/*
// @grant        none
// @run-at       document-idle
// @downloadURL  https://strawwaffle.dev/dgg-dvr/kick.user.js
// @updateURL    https://strawwaffle.dev/dgg-dvr/kick.user.js
// ==/UserScript==

// A Kick VOD page describes its video for search engines (a VideoObject with the playlist as
// contentUrl and the go-live time as uploadDate). This reads that from the page itself, the
// same address fetched again, since Kick swaps pages without reloading, and opens DGG DVR
// with it at the moment the Kick player is at. Nothing else on Kick is read or changed.
(() => {
  "use strict";
  const DVR = "https://strawwaffle.dev/dgg-dvr/watch.html";
  const VOD_PAGE = /^\/[^/]+\/videos\/[0-9a-f-]{36}\/?$/i;
  let shown = null; // the page the button is for

  async function videoOf(url) {
    const html = await (await fetch(url, { credentials: "include" })).text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try { data = JSON.parse(s.textContent); } catch { continue; }
      for (const d of [].concat(data, data["@graph"] || [])) {
        if (d && d["@type"] === "VideoObject" && /\.m3u8/.test(d.contentUrl || "")) {
          return { src: d.contentUrl, start: Math.floor(Date.parse(d.uploadDate) / 1000) || null, title: d.name || "" };
        }
      }
    }
    const og = doc.querySelector('meta[property="og:video"]');
    return og && /\.m3u8/.test(og.content) ? { src: og.content, start: null, title: doc.title.replace(/ - .*$/, "") } : null;
  }

  // Beside Kick's Subscribe button (the one on screen; there's a hidden copy for small
  // windows), styled to match its height; in the corner if that row isn't there.
  function button(video) {
    const b = document.createElement("a");
    b.id = "dgg-dvr-open";
    b.textContent = "▶ DGG DVR";
    b.title = "Watch this VOD in DGG DVR with destiny.gg chat";
    b.href = "#";
    Object.assign(b.style, {
      display: "inline-flex", alignItems: "center", flex: "none", padding: "0 14px", height: "40px",
      background: "#060908", color: "#6ef2c9", border: "1px solid #3f8f78", borderRadius: "6px",
      font: "600 15px/1 ui-monospace, monospace", textDecoration: "none", cursor: "pointer", whiteSpace: "nowrap",
    });
    b.onmouseenter = () => { b.style.borderColor = "#6ef2c9"; };
    b.onmouseleave = () => { b.style.borderColor = "#3f8f78"; };
    b.onclick = (e) => {
      e.preventDefault();
      // Kick's page holds several <video>s (an ad clip, spares): the player is the big one on screen.
      const player = [...document.querySelectorAll("video")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
      const t = player ? Math.floor(player.currentTime || 0) : 0;
      if (player) player.pause();
      const u = new URL(DVR);
      u.searchParams.set("kick", video.src);
      if (video.start) u.searchParams.set("start", video.start);
      if (video.title) u.searchParams.set("title", video.title);
      if (t > 1) u.searchParams.set("t", t);
      window.open(u, "_blank", "noopener");
    };
    return b;
  }
  function place(b) {
    const sub = [...document.querySelectorAll('[data-testid="sub-button"]')].find((x) => x.offsetParent);
    if (sub) {
      Object.assign(b.style, { position: "", right: "", bottom: "", zIndex: "", height: sub.offsetHeight + "px", borderRadius: getComputedStyle(sub).borderRadius });
      if (b.previousElementSibling !== sub) sub.after(b);
    } else if (!b.isConnected || b.style.position !== "fixed") {
      Object.assign(b.style, { position: "fixed", right: "16px", bottom: "16px", zIndex: 99999 });
      document.body.append(b);
    }
  }

  async function check() {
    const page = location.pathname;
    if (page === shown) return;
    shown = page;
    current?.remove(); current = null;
    if (!VOD_PAGE.test(page)) return;
    try {
      const video = await videoOf(location.href);
      if (video && location.pathname === page) { current = button(video); place(current); }
    } catch { /* not a VOD we can read: no button */ }
  }
  let current = null;
  check();
  // Kick changes pages without reloading and redraws its buttons: keep up with both.
  setInterval(() => { check(); if (current) place(current); }, 1000);
})();
