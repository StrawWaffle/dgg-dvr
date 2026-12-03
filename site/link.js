"use strict";
// How much style.css scales the page up on wide windows (html { zoom }). Mouse positions and
// getBoundingClientRect() come in screen pixels; widths and style values are in page pixels.
const pageZoom = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;

// A pasted YouTube link (or bare video id) as { id, t } for watch.html, or null.
function parseVideoLink(text) {
  text = String(text || "").trim();
  if (/^[\w-]{11}$/.test(text)) return { id: text, t: null };
  let u;
  try { u = new URL(/^https?:\/\//i.test(text) ? text : "https://" + text); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  let id = null;
  if (host === "youtu.be") id = u.pathname.slice(1, 12);
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id = u.searchParams.get("v") || (u.pathname.match(/^\/(?:live|shorts|embed|v)\/([\w-]{11})/) || [])[1] || null;
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  const t = u.searchParams.get("t") || u.searchParams.get("start");
  return { id, t: t && /^(\d+|(\d+h)?(\d+m)?(\d+s)?)$/.test(t) ? t : null };
}

// Wires a <form> holding an <input> to open the pasted video in the player.
function pasteBox(form, input) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    // A Kick recording's playlist plays directly; a Kick page needs the userscript to find it.
    if (/^https:\/\/stream\.kick\.com\/.+\.m3u8/.test(text)) { location.href = `watch.html?kick=${encodeURIComponent(text)}`; return; }
    if (/^(https?:\/\/)?(www\.)?kick\.com\//.test(text)) { input.setCustomValidity("Kick pages can't be read from here: open the VOD on Kick and use the DGG DVR button (kick.user.js)"); input.reportValidity(); return; }
    const v = parseVideoLink(input.value);
    if (!v) { input.setCustomValidity("That doesn't look like a YouTube link"); input.reportValidity(); return; }
    location.href = `watch.html?v=${encodeURIComponent(v.id)}${v.t ? "&t=" + encodeURIComponent(v.t) : ""}`;
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
}

// ---------- time zones ----------
// The viewer's chosen zone ("" = the browser's own), kept in localStorage with the guide's other settings.
function prefZone() {
  try { return JSON.parse(localStorage.getItem("dvr:guide") || "{}").tz || ""; } catch { return ""; }
}
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const zoneName = (tz) => tz || browserZone();
const zoneFormats = new Map();
// Calendar parts of a unix time in a zone: { y, m, d, h, mi, s, dow }.
// Both are slow-ish (Intl formatting) and the overview asks for thousands, so answers are kept.
const zoneMemo = new Map();
function zoneParts(unix, tz) {
  const zone = zoneName(tz), key = zone + unix;
  if (zoneMemo.has(key)) return { ...zoneMemo.get(key) };
  if (zoneMemo.size > 50000) zoneMemo.clear();
  if (!zoneFormats.has(zone)) {
    zoneFormats.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
  }
  const p = {};
  for (const { type, value } of zoneFormats.get(zone).formatToParts(new Date(unix * 1000))) p[type] = +value;
  const parts = { y: p.year, m: p.month, d: p.day, h: p.hour % 24, mi: p.minute, s: p.second };
  parts.dow = new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
  zoneMemo.set(key, parts);
  return { ...parts };
}
// Unix time of a wall-clock moment (y, m 1-12, d, h, mi, s) in a zone; DST-safe.
function zoneTime(y, m, d, h = 0, mi = 0, s = 0, tz) {
  const want = Date.UTC(y, m - 1, d, h, mi, s) / 1000, key = `t${zoneName(tz)}${want}`;
  if (zoneMemo.has(key)) return zoneMemo.get(key);
  let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = zoneParts(guess, tz);
    guess += want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) / 1000;
  }
  zoneMemo.set(key, guess);
  return guess;
}
// Zones for a picker: common ones first, then every zone the browser knows.
function zoneOptions() {
  const common = [["America/New_York", "US Eastern"], ["America/Chicago", "US Central"], ["America/Los_Angeles", "US Pacific"], ["UTC", "UTC"], ["Europe/London", "London"], ["Europe/Berlin", "Central Europe"]];
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return { common, all: all.filter((z) => !common.some(([c]) => c === z)) };
}

// Kinds of LWOD segment, by the label before the colon ("Watching: ..."), with their colours.
const KINDS = [
  ["Watching", "#5f9ea0", /^(watching|ipad|meme|media)/i],
  ["Links", "#c8794a", /^(clicking links|links|r\/lsf|reddit)/i],
  ["Talking", "#6fbf8e", /^(talking w|convo w|call-ins|call ins)/i],
  ["Event", "#d9b44a", /^(events?|debate)/i],
  ["Gaming", "#8fb34a", /^"?gaming/i],
  ["Reading", "#9a86c8", /^(research|reading)/i],
  ["Slop", "#c46a8c", /slop/i],
  ["Chatting", "#8a9098", /^(chatting|tangent|\?\?\?)/i],
  ["AFK", "#4a4e55", /^afk/i],
  ["Other", "#b0a57f", /./],
];
const kindOf = (label) => {
  const p = (label.match(/^([^:]{1,30}):/) || [, ""])[1].trim();
  return KINDS.findIndex((k) => k[2].test(p));
};
