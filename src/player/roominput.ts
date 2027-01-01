// Writing in a room: the box, the suggestions over it, the emote list. Behaves as destiny.gg's chat
// does (lib/chatwords.ts has the rules).
import { Sent, Suggest } from "../lib/chatwords";
import { $, store, stored } from "../ui/dom";
import { emoteEl } from "./chat";

const words = new Suggest();
let box: HTMLTextAreaElement, bar: HTMLElement, list: HTMLElement;
let sent: Sent, closing: ReturnType<typeof setTimeout> | undefined;
let emotes: string[] = [];
/** A mouse, or a phone, where the keyboard only comes up when asked for. */
const desk = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

// ---------- suggestions ----------
function draw() {
  clearTimeout(closing);
  $("room-form").classList.toggle("suggests", words.open);
  if (!words.open) return; // what was there fades out
  closing = setTimeout(close, 15000);
  list.replaceChildren(...words.results.map((w, i) => {
    const li = document.createElement("li"), name = document.createElement("span");
    li.id = `room-auto-${i}`; li.setAttribute("role", "option");
    if (w.emote) { const p = document.createElement("span"); p.className = "pic"; p.append(emoteEl(w.text)); li.append(p); }
    name.textContent = w.text; li.append(name);
    li.onmousedown = (e) => e.preventDefault(); // the box keeps the caret
    li.onclick = () => put(words.pick(i));
    return li;
  }));
  mark();
}
function mark() {
  [...list.children].forEach((li, i) => { li.classList.toggle("on", i === words.picked); li.setAttribute("aria-selected", String(i === words.picked)); });
  const on = list.children[words.picked] as HTMLElement | undefined;
  if (on) box.setAttribute("aria-activedescendant", on.id); else box.removeAttribute("aria-activedescendant");
  bar.scrollLeft = on ? on.offsetLeft + on.offsetWidth / 2 - bar.clientWidth / 2 : 0;
}
function close() { words.close(); draw(); }
function put(r: { text: string; caret: number } | null) {
  if (!r) return;
  box.focus(); box.value = r.text; box.setSelectionRange(r.caret, r.caret);
  fit(); mark();
}

// ---------- the box ----------
function fit() {
  box.style.height = "";
  box.style.height = `${Math.min(140, Math.max(box.offsetHeight, box.scrollHeight + 2))}px`;
}
export function focusBox(): void { if (desk() && !box.disabled) box.focus({ preventScroll: true }); }

/** The names there now; the ones who talk come first. */
export const peopleHere = (names: string[]): void => words.people(names, Date.now());
export const talked = (name: string, ts: number): void => words.add(name, false, ts);
export const calledYou = (name: string): void => words.calledBy(name);
export function emotesAre(names: string[]): void { emotes = [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())); for (const e of names) words.add(e, true); }

// ---------- what opens over the chat ----------
const MENUS = ["room-emotes", "room-people"];
export function openMenu(id: string | null): void {
  for (const m of MENUS) {
    const on = m === id && $(m).hidden;
    $(m).hidden = !on;
    $(`${m}-key`).setAttribute("aria-expanded", String(on));
    if (!on) continue;
    const find = $(m).querySelector<HTMLInputElement>("input")!;
    find.value = ""; find.dispatchEvent(new Event("input"));
    if (desk()) find.focus({ preventScroll: true });
  }
}
function drawEmotes(find: string) {
  const f = find.trim().toLowerCase();
  $("room-emote-list").replaceChildren(...emotes.filter((e) => e.toLowerCase().includes(f)).map((e) => {
    const b = document.createElement("button");
    b.type = "button"; b.title = e; b.append(emoteEl(e));
    b.onclick = () => { openMenu(null); const t = box.value.trim(); box.value = `${t}${t ? " " : ""}${e} `; fit(); close(); focusBox(); };
    return b;
  }));
}

/** say: sends it; false keeps it in the box. */
export function initInput(say: (text: string) => boolean): void {
  box = $<HTMLTextAreaElement>("room-say"); bar = $("room-auto"); list = bar.querySelector("ul")!;
  sent = new Sent(stored<string[]>("dvr:room-sent", []));
  let shift = false;
  const submit = () => {
    const text = box.value.trim();
    words.keep(Date.now()); close();
    if (!text || !say(text)) return;
    sent.add(text); store("dvr:room-sent", JSON.stringify(sent.list));
    box.value = ""; fit();
  };
  box.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Shift") { shift = true; words.shift(true); draw(); return; }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const t = e.key === "ArrowUp" ? sent.up(box.value) : sent.down();
      if (t !== null) { box.value = t; box.setSelectionRange(t.length, t.length); fit(); close(); }
      return;
    }
    sent.stop();
    if (e.key === "Enter" && !e.ctrlKey) { e.preventDefault(); submit(); return; }
    if (e.key === "Escape" && words.open) { e.stopPropagation(); close(); return; }
    if (e.key !== "Tab" || e.ctrlKey || e.altKey) return;
    if (words.open) { e.preventDefault(); put(words.next()); return; }
    if (!e.shiftKey) { words.callersAt(box.value, box.selectionStart); if (words.open) draw(); }
    if (words.open || (box.value && !e.shiftKey)) e.preventDefault(); // an empty box lets Tab go on, for who moves by keyboard
  });
  box.addEventListener("keyup", (e) => { if (e.key === "Shift" && shift) { shift = false; words.shift(false); draw(); } });
  box.addEventListener("input", (e) => {
    const typed = (e as InputEvent).inputType?.startsWith("insert") ?? false;
    fit();
    if (!box.value.trim()) { close(); return; }
    if (typed) words.keep(Date.now());
    words.search(box.value, box.selectionStart, { shift, typed });
    draw();
  });
  box.addEventListener("mouseup", () => {
    if (box.selectionStart !== box.selectionEnd || !box.value.trim()) { close(); return; }
    words.search(box.value, box.selectionStart); draw();
  });
  box.addEventListener("blur", () => { shift = false; });
  $<HTMLFormElement>("room-form").onsubmit = (e) => { e.preventDefault(); submit(); };
  for (const m of MENUS) {
    $(`${m}-key`).onclick = () => openMenu(m);
    $(m).querySelector<HTMLButtonElement>(".shut")!.onclick = () => { openMenu(null); focusBox(); };
  }
  // Wherever the focus is: a list drawn again takes it along.
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && MENUS.some((m) => !$(m).hidden)) { e.stopPropagation(); openMenu(null); focusBox(); } }, true);
  const find = $<HTMLInputElement>("room-emote-find");
  find.oninput = () => drawEmotes(find.value);
  // A click in the chat closes what's open and goes back to writing, unless text was selected.
  $("room-lines").addEventListener("mouseup", () => { openMenu(null); if (!getSelection()?.toString()) focusBox(); });
}
