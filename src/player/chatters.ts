// Chatters, as destiny.gg chat does it: click a name to focus them (everyone else fades; click more
// names to add them, anywhere else in chat or Esc to stop), click a name mentioned in a message to
// follow the conversation between the two (the same fade). Right click (a long press on a phone) on
// a name, or ⋯ on the focus bar, opens its menu: highlight or hide them for good (the lists live in
// this browser and show in the ⚙ menu), or list their messages. Names can also be typed into the ⚙
// menu to hide them, and HARSH also hides messages that mention a hidden name (destiny.gg's "Harsh
// ignore"). And the chat column's width, dragged at its inner edge.
import { $, pageZoom, store, stored, unstore } from "../ui/dom";
import { typedNames } from "../lib/chattext";
import { osd } from "./deck";
import { showSide } from "./chapters";

let people: { hl: string[]; hide: string[]; harsh?: boolean } = { hl: [], hide: [] };
let css: HTMLStyleElement;
// Who stays bright: a conversation between two, or the names focused (lower case, as data-username,
// each with its name as shown). Never both.
type Dim = { kind: "convo" | "focus"; names: string[]; shown: string[] } | null;
let dim: Dim = null, dimCss: HTMLStyleElement;

function setDim(d: Dim) {
  dim = d && d.names.length && !(d.kind === "convo" && d.names[0] === d.names[1]) ? d : null;
  const keep = dim ? dim.names.map((n) => `:not([data-username="${CSS.escape(n)}"])`).join("") : "";
  dimCss.textContent = dim ? `#lines li${keep} { opacity: .28; }` : "";
  const bar = $("convo");
  bar.hidden = !dim;
  if (!dim) return;
  bar.querySelector(".what")!.textContent = dim.kind === "convo" ? "CONVERSATION" : "FOCUS";
  bar.querySelector(".who")!.textContent = dim.shown.join(dim.kind === "convo" ? " ↔ " : ", ");
  bar.querySelector<HTMLElement>(".menu")!.hidden = dim.kind !== "focus" || dim.names.length !== 1;
}
/** A click on a name: focus them, or add them to the names focused; again: take them out. */
function focusName(n: string, shown: string) {
  const d = dim?.kind === "focus" ? dim : { kind: "focus" as const, names: [], shown: [] };
  const i = d.names.indexOf(n);
  setDim(i >= 0 ? { ...d, names: d.names.filter((_, j) => j !== i), shown: d.shown.filter((_, j) => j !== i) }
    : { ...d, names: [...d.names, n], shown: [...d.shown, shown] });
}

function applyPeople() {
  const sel = (n: string) => `#lines li[data-username="${CSS.escape(n)}"]`;
  css.textContent = people.hl.map((n) => `${sel(n)} { background: #262212; box-shadow: inset 2px 0 #c9a640; }`).join("\n")
    + "\n" + people.hide.map((n) => `${sel(n)} { display: none; }`).join("\n")
    + (people.harsh ? "\n" + people.hide.map((n) => `#lines li[data-mentioned~="${CSS.escape(n)}"] { display: none; }`).join("\n") : "");
  store("dvr:people", people);
  $<HTMLInputElement>("harsh").checked = !!people.harsh;
  const box = $("chat-menu").querySelector(".people")!;
  box.textContent = "";
  for (const [list, label] of [["hl", "HIGHLIGHTED"], ["hide", "HIDDEN"]] as const) {
    if (!people[list].length) continue;
    const p = document.createElement("p"); p.className = "k"; p.textContent = label; box.append(p);
    for (const n of people[list]) {
      const row = document.createElement("div"); row.className = "who";
      const s = document.createElement("span"); s.textContent = n;
      const x = document.createElement("button"); x.type = "button"; x.textContent = "×"; x.title = `Stop ${list === "hl" ? "highlighting" : "hiding"} ${n}`;
      x.onclick = (e) => { e.stopPropagation(); people[list] = people[list].filter((y) => y !== n); applyPeople(); };
      row.append(s, x); box.append(row);
    }
  }
  if (!box.children.length) { const p = document.createElement("p"); p.className = "k"; p.textContent = "RIGHT CLICK A NAME IN CHAT TO HIGHLIGHT OR HIDE THEM"; box.append(p); }
}
function toggleIn(list: "hl" | "hide", n: string) {
  const other = list === "hl" ? "hide" : "hl";
  people[other] = people[other].filter((y) => y !== n);
  people[list] = people[list].includes(n) ? people[list].filter((y) => y !== n) : [...people[list], n];
  applyPeople();
}

// ---------- resizing the chat column ----------
// Drag its inner edge (left, or right when chat is on the left); double-click for the default.
// Wide screens only (on phones chat sits below).
const CHAT_W = 380;
function setChatWidth(w: number) {
  w = Math.round(Math.max(260, Math.min(w, window.innerWidth / pageZoom() * 0.6)));
  $("chat").style.width = w === CHAT_W ? "" : w + "px";
  if (w === CHAT_W) unstore("dvr:chatw"); else store("dvr:chatw", String(w));
}

export function initChatters(): void {
  people = { hl: [], hide: [], ...stored<Partial<typeof people>>("dvr:people", {}) };
  css = document.createElement("style");
  document.head.append(css);
  const userMenu = $("user-menu");
  dimCss = document.createElement("style");
  document.head.append(dimCss);
  const bar = $("convo");
  bar.querySelector<HTMLButtonElement>(".close")!.onclick = () => setDim(null);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && dim) setDim(null); });

  const openMenu = (n: string, shown: string, at: Element) => {
    userMenu.textContent = "";
    const head = document.createElement("p"); head.textContent = shown; userMenu.append(head);
    for (const [label, fn] of [
      [people.hl.includes(n) ? "STOP HIGHLIGHTING" : "HIGHLIGHT", () => toggleIn("hl", n)],
      [people.hide.includes(n) ? "SHOW AGAIN" : "HIDE", () => { toggleIn("hide", n); osd(people.hide.includes(n) ? `HIDING ${shown}` : `SHOWING ${shown}`); }],
      ["THEIR MESSAGES", () => { $<HTMLInputElement>("chat-search").value = "@" + shown; showSide("search"); }],
    ] as const) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = label;
      b.onclick = () => { userMenu.hidden = true; fn(); };
      userMenu.append(b);
    }
    const box = $("chat").getBoundingClientRect(), r = at.getBoundingClientRect(), z = pageZoom();
    userMenu.hidden = false;
    userMenu.style.left = Math.max(8, Math.min((r.left - box.left) / z, box.width / z - userMenu.offsetWidth - 8)) + "px";
    userMenu.style.top = Math.min((r.bottom - box.top) / z + 4, box.height / z - userMenu.offsetHeight - 8) + "px";
  };
  const nameOf = (a: Element) => { const n = a.closest("li")!.dataset.username!; return [n, a.textContent || n] as const; };
  bar.querySelector<HTMLButtonElement>(".menu")!.onclick = (e) => {
    e.stopPropagation();
    if (dim?.kind === "focus" && dim.names.length === 1) openMenu(dim.names[0]!, dim.shown[0]!, e.currentTarget as Element);
  };

  const lines = $("lines");
  // A long press on a phone, where there's no right click (Android sends contextmenu for it as well;
  // iOS doesn't): the menu, and the click that follows is let go.
  let pressTimer = 0, pressed = false;
  lines.addEventListener("pointerdown", (e) => {
    pressed = false;
    const a = (e.target as Element).closest("a.user");
    if (!a || e.pointerType === "mouse") return;
    pressTimer = window.setTimeout(() => { pressed = true; const [n, shown] = nameOf(a); openMenu(n, shown, a); }, 500);
  });
  for (const ev of ["pointerup", "pointercancel", "pointermove"] as const) lines.addEventListener(ev, (e) => {
    if (ev === "pointermove" && Math.hypot(e.movementX, e.movementY) < 4) return;
    clearTimeout(pressTimer);
  });
  lines.addEventListener("contextmenu", (e) => {
    const a = (e.target as Element).closest("a.user");
    if (!a) return;
    e.preventDefault();
    clearTimeout(pressTimer);
    if (pressed) return;
    const [n, shown] = nameOf(a);
    openMenu(n, shown, a);
  });
  lines.addEventListener("click", (e) => {
    if (pressed) { pressed = false; e.stopPropagation(); return; }
    const t = e.target as Element;
    const m = t.closest<HTMLElement>("a.mention");
    if (m) {
      e.stopPropagation();
      const li = m.closest("li")!, author = li.dataset.username!, other = m.dataset.nick!;
      const same = dim?.kind === "convo" && dim.names.includes(author) && dim.names.includes(other);
      setDim(same ? null : { kind: "convo", names: [author, other], shown: [li.querySelector("a.user")?.textContent ?? author, m.textContent!.replace(/^@|[^A-Za-z0-9_]+$/g, "")] });
      return;
    }
    const a = t.closest("a.user");
    if (a) {
      e.stopPropagation();
      if (!userMenu.hidden) { userMenu.hidden = true; return; }
      const [n, shown] = nameOf(a);
      focusName(n, shown);
      return;
    }
    // Anywhere else in chat ends the fade, as on destiny.gg, but not a link, a message's time
    // (copies its link), a spoiler or text being selected.
    if (dim && !t.closest("a, button, .time, .spoiler") && !getSelection()?.toString()) setDim(null);
  });
  document.addEventListener("click", (e) => { if (!userMenu.hidden && !(e.target as Element).closest("#user-menu")) userMenu.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") userMenu.hidden = true; });
  $("lines").addEventListener("scroll", () => (userMenu.hidden = true));
  const form = document.createElement("form");
  form.className = "ignore";
  form.innerHTML = `<input type="text" placeholder="Hide a name (Enter)" aria-label="Hide chatters by name, separated by spaces" autocomplete="off" spellcheck="false">`
    + `<label title="Also hide messages that mention a hidden name"><input type="checkbox" id="harsh">HARSH: ALSO HIDE MENTIONS</label>`;
  const typed = form.querySelector<HTMLInputElement>("input[type=text]")!;
  form.onsubmit = (e) => {
    e.preventDefault();
    const names = typedNames(typed.value);
    if (!names.length) return;
    people.hl = people.hl.filter((n) => !names.includes(n));
    people.hide = [...new Set([...people.hide, ...names])];
    typed.value = "";
    applyPeople();
    osd(`HIDING ${names.join(", ").toUpperCase()}`);
  };
  form.querySelector<HTMLInputElement>("#harsh")!.onchange = (e) => { people.harsh = (e.target as HTMLInputElement).checked; applyPeople(); };
  const box = document.createElement("div");
  box.className = "people";
  $("chat-menu").append(form, box);
  applyPeople();

  const w = stored<number>("dvr:chatw", 0);
  if (w) setChatWidth(w);
  const handle = $("chat-resize");
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing"); // the video frame would swallow the pointer otherwise
    const move = (ev: PointerEvent) => setChatWidth((document.body.classList.contains("chat-left") ? ev.clientX : window.innerWidth - ev.clientX) / pageZoom());
    const up = () => { handle.removeEventListener("pointermove", move); document.body.classList.remove("resizing"); };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up, { once: true });
    handle.addEventListener("pointercancel", up, { once: true });
  });
  handle.addEventListener("dblclick", () => setChatWidth(CHAT_W));
}
