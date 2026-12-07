// Chatters: click a name in chat to highlight or hide them (the lists live in this browser and
// show in the ⚙ menu); click a name mentioned in a message to follow the conversation between the
// two (everyone else fades, until × or Esc); and the chat column's width, dragged at its inner edge.
// Names can also be typed into the ⚙ menu to hide them, and HARSH also hides messages that mention
// a hidden name (destiny.gg's "Harsh ignore").
import { $, pageZoom, store, stored, unstore } from "../ui/dom";
import { typedNames } from "../lib/chattext";
import { osd } from "./deck";
import { showSide } from "./chapters";

let people: { hl: string[]; hide: string[]; harsh?: boolean } = { hl: [], hide: [] };
let css: HTMLStyleElement;
let convo: [string, string] | null = null, convoCss: HTMLStyleElement; // lower case, as data-username

function setConvo(pair: [string, string] | null, shown: [string, string] = ["", ""]) {
  convo = pair && pair[0] !== pair[1] ? pair : null;
  const sel = (n: string) => `[data-username="${CSS.escape(n)}"]`;
  convoCss.textContent = convo ? `#lines li:not(${sel(convo[0])}):not(${sel(convo[1])}) { opacity: .28; }` : "";
  const bar = $("convo");
  bar.hidden = !convo;
  if (convo) bar.querySelector(".who")!.textContent = `${shown[0]} ↔ ${shown[1]}`;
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
  if (!box.children.length) { const p = document.createElement("p"); p.className = "k"; p.textContent = "CLICK A NAME IN CHAT TO HIGHLIGHT OR HIDE THEM"; box.append(p); }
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
  convoCss = document.createElement("style");
  document.head.append(convoCss);
  $("convo").querySelector("button")!.onclick = () => setConvo(null);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && convo) setConvo(null); });
  $("lines").addEventListener("click", (e) => {
    const m = (e.target as Element).closest<HTMLElement>("a.mention");
    if (m) {
      e.stopPropagation();
      const li = m.closest("li")!, author = li.dataset.username!, other = m.dataset.nick!;
      const same = !!convo && convo.includes(author) && convo.includes(other);
      setConvo(same ? null : [author, other], [li.querySelector("a.user")?.textContent ?? author, m.textContent!.replace(/^@|[^A-Za-z0-9_]+$/g, "")]);
      return;
    }
    const a = (e.target as Element).closest("a.user");
    if (!a) return;
    e.stopPropagation();
    const n = a.closest("li")!.dataset.username!, shown = a.textContent ?? n;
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
    const box = $("chat").getBoundingClientRect(), r = a.getBoundingClientRect(), z = pageZoom();
    userMenu.hidden = false;
    userMenu.style.left = Math.min((r.left - box.left) / z, box.width / z - userMenu.offsetWidth - 8) + "px";
    userMenu.style.top = Math.min((r.bottom - box.top) / z + 4, box.height / z - userMenu.offsetHeight - 8) + "px";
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
