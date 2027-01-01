// Watching together (src/player/room.ts is the browser's side): a room is a tape, where it is and
// whether it plays, the people in it and what they've said. Everything is in memory and goes with the
// room: when it has been empty for EMPTY_MS, without a host for HOSTLESS_MS, or when this service restarts.
//
// A room's id is the hash of its host's key (roomId), so the host's browser can open the same room
// again after a restart, and nobody else can: the link gives away the id, never the key.
//
// Only somebody signed in with destiny.gg makes a room or hosts one (owner, 1 Jan 2027), and the admin page
// can ban an account from that, or anybody from every room (bans.ts). Others may join with a typed name, as far
// as the host lets guests: talk, only watch, or not at all.
//
// Messages are JSON, {t: type, …}. From a browser: hello, play, tape, say, grant, host, remove, guests, ping.
// To it: welcome, people, play, tape, said, note, no (why it was refused, final), pong.
import { createHash, randomBytes } from "node:crypto";

export const ROOM_MAX = 200;      // people; a limit for the server's sake, not for the room's
const ROOMS_MAX = 500;
const EMPTY_MS = 10 * 60_000;
const HOSTLESS_MS = 60 * 60_000;  // only guests left in it
const SAID_KEPT = 150;            // messages somebody joining sees
const SAID_LENGTH = 500;
const SAY_BURST = 6, SAY_PER_MS = 1500; // six at once, then one every 1.5 s
const ACT_BURST = 20, ACT_PER_MS = 250;

export const roomId = (key: string) => createHash("sha256").update(`room:${key}`).digest("base64url").slice(0, 12);

/** Somebody's connection, as the room needs it. */
export interface Line { send(m: object): void; close(): void }
export interface User { dggId: string; username: string; flairs?: string[] }
export interface Person { id: string; name: string; guest: boolean; flairs: string[]; host: boolean; control: boolean }
/** Where the tape is: at `at` seconds at the server's time `ts`, going at `rate` when playing. */
export interface Play { at: number; playing: boolean; rate: number; ts: number }
interface Said { id: number; from: string; name: string; guest: boolean; flairs: string[]; text: string; ts: number }
interface Member extends Person { line: Line; back: string; ip: string; account: string | null; say: Bucket; act: Bucket }
/** What somebody who isn't signed in may do in a room. */
export type Guests = "talk" | "watch" | "no";
const isGuests = (v: unknown): v is Guests => v === "talk" || v === "watch" || v === "no";
/** Who the admin keeps from hosting, or out (bans.ts). */
export interface Keeper { mayHost(account: string | null): boolean; mayJoin(account: string | null, ip: string): boolean }
/** from: where they began on this tape, for who comes later and wants to see it all; at: when that was. */
interface Room { id: string; guests: Guests; tape: string; play: Play; from: number; fromAt: number; people: Map<string, Member>; said: Said[]; removed: Set<string>; left: Map<string, { id: string; name: string; ip: string; account: string | null; control: boolean; host: boolean; at: number }>; empty: number; hostless: number; n: number }
interface Bucket { left: number; at: number }

const TAPE_KEYS: Record<string, RegExp> = {
  v: /^[\w-]{11}$/, kick: /^(?:[\w-]{12}|https:\/\/stream\.kick\.com\/[\w./-]+\.m3u8)$/, start: /^\d{9,11}$/, exp: /^\d{9,11}$/,
  chat: /^\d{9,11}$/, len: /^\d{2,6}$/, film: /^\d{1,6}$/, run: /^\d{1,6}$/, live: /^1$/, nochat: /^1$/, ch: /^[\w-]{1,40}$/, title: /^[^\u0000-\u001f]{1,200}$/,
};
/** A tape as a query of the player's own (watch.html?…), only the parts that say which tape; null if it names none. */
export function cleanTape(q: unknown): string | null {
  if (typeof q !== "string" || q.length > 1500) return null;
  const out = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(q)) if (TAPE_KEYS[k]?.test(v) && !out.has(k)) out.set(k, v);
  return out.has("v") || out.has("kick") || out.has("chat") ? out.toString() : null;
}
/** Which tape it is, whatever else its query says (its start time, its title). */
function tapeKey(tape: string): string {
  const q = new URLSearchParams(tape), kick = q.get("kick");
  return kick ? /\/([\w-]+)\/media\//.exec(kick)?.[1] ?? kick : q.get("v") ?? `${q.get("chat")} ${q.get("len")}`;
}
/** A name somebody typed: letters, digits, _ and single spaces. */
export function cleanName(s: unknown): string | null {
  const n = typeof s === "string" ? s.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
  return /^[\p{L}\p{N}_][\p{L}\p{N}_ -]{0,23}$/u.test(n) ? n : null;
}
const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export const placeAt = (p: Play, now: number) => (p.playing ? p.at + ((now - p.ts) / 1000) * p.rate : p.at);

export class Rooms {
  readonly rooms = new Map<string, Room>();
  private now: () => number;
  private keeper: Keeper;
  constructor(now: () => number = Date.now, keeper: Keeper = { mayHost: (a) => !!a, mayJoin: () => true }) { this.now = now; this.keeper = keeper; }

  /** What a room is showing, for whoever has its link and hasn't joined yet. */
  peek(id: string): { tape: string; guests: Guests } | null { const r = this.rooms.get(id); return r ? { tape: r.tape, guests: r.guests } : null; }
  /** For the admin page: who is in which room, and who left within ten minutes. Nothing that was said. */
  list() {
    return [...this.rooms.values()].map((r) => ({ id: r.id, tape: r.tape,
      people: [...r.people.values()].map(({ id, name, guest, host }) => ({ id, name, guest, host, here: true }))
        .concat([...r.left.values()].filter((l) => !r.people.has(l.id)).map((l) => ({ id: l.id, name: l.name, guest: !l.account, host: false, here: false }))) }));
  }
  /** Who that is, for a ban; the address stays on the server. */
  find(roomId: string, id: string): { name: string; account: string | null; ip: string } | null {
    const r = this.rooms.get(roomId), p = r?.people.get(id) ?? [...(r?.left.values() ?? [])].find((l) => l.id === id);
    return p ? { name: p.name, account: p.account, ip: p.ip } : null;
  }
  /** After the admin changed the bans: those kept out go, hosts who may not host any more hand over. */
  enforce(): void {
    for (const room of this.rooms.values()) {
      let changed = false;
      for (const p of [...room.people.values()]) {
        if (!this.keeper.mayJoin(p.account, p.ip)) { this.out(room, p, "out"); changed = true; }
        else if (p.host && !this.keeper.mayHost(p.account)) { p.host = p.control = false; changed = true; }
      }
      for (const l of room.left.values()) if (l.host && !this.keeper.mayHost(l.account)) l.host = l.control = false;
      if (changed) this.tell(room, { t: "people", people: this.people(room) });
    }
    this.sweep();
  }
  private out(room: Room, p: Member, why: string): void {
    room.people.delete(p.id);
    p.line.send({ t: "no", why }); p.line.close();
    if (!room.people.size) room.empty = this.now();
  }

  /** Somebody new: the first message has to be hello. */
  join(line: Line, who: { ip: string; user: User | null }): { message(m: unknown): void; gone(): void } {
    let me: Member | null = null, room: Room | null = null;
    const refuse = (why: string) => { line.send({ t: "no", why }); line.close(); };
    return {
      message: (raw) => {
        const m = obj(raw);
        if (m.t === "ping") { line.send({ t: "pong", c: m.c ?? null, now: this.now() }); return; }
        if (!me || !room) {
          if (m.t !== "hello") return;
          const r = this.hello(line, who, m);
          if (typeof r === "string") refuse(r); else [room, me] = r;
          return;
        }
        if (room.people.get(me.id) !== me) return; // removed, or taken over by the same person's new connection
        this.heard(room, me, m);
      },
      gone: () => { if (room && me && room.people.get(me.id) === me) this.leave(room, me); },
    };
  }

  private hello(line: Line, who: { ip: string; user: User | null }, m: Record<string, unknown>): [Room, Member] | string {
    this.sweep();
    if (!this.keeper.mayJoin(who.user?.dggId ?? null, who.ip)) return "out";
    const key = typeof m.key === "string" && /^[\w-]{20,80}$/.test(m.key) ? m.key : null;
    const id = key ? roomId(key) : typeof m.room === "string" ? m.room : "";
    let room = this.rooms.get(id);
    if (!room) {
      const tape = cleanTape(m.tape);
      if (!key) return "gone"; // only its host can open it (again)
      if (!who.user) return "signin";
      if (!this.keeper.mayHost(who.user.dggId)) return "banned";
      if (!tape) return "tape";
      if (this.rooms.size >= ROOMS_MAX) return "full";
      const p = obj(m.play);
      room = { id, tape, guests: isGuests(m.guests) ? m.guests : "talk", people: new Map(), said: [], removed: new Set(), left: new Map(), empty: 0, hostless: 0, n: 0, from: num(p.at, 0, 1e7) ?? 0, fromAt: this.now(),
        play: { at: num(p.at, 0, 1e7) ?? 0, playing: p.playing === true, rate: num(p.rate, .25, 4) ?? 1, ts: this.now() } };
      this.rooms.set(id, room);
    }
    const account = who.user?.dggId ?? null;
    if (room.removed.has(account ? `a${account}` : `i${who.ip}`)) return "removed";
    if (room.people.size >= ROOM_MAX) return "full";
    if (!who.user && room.guests === "no") return "members";
    const name = who.user?.username ?? cleanName(m.name);
    if (!name) return "name";
    // Back after a dropped connection: the same person, with what they could do.
    const back = typeof m.back === "string" ? m.back : "";
    const was = back ? room.left.get(back) ?? [...room.people.values()].find((p) => p.back === back) ?? null : null;
    if (was && "line" in was) { room.people.delete(was.id); was.line.close(); }
    if (back) room.left.delete(back);
    const first = !([...room.people.values()].some((p) => p.host) || [...room.left.values()].some((l) => l.host && this.now() - l.at < 30_000));
    const host = this.keeper.mayHost(account) && (was ? was.host : !!key && first);
    const taken = new Set([...room.people.values()].map((p) => p.name.toLowerCase()));
    let shown = name;
    if (!who.user) for (let i = 2; taken.has(shown.toLowerCase()); i++) shown = `${name} ${i}`;
    const me: Member = { id: was?.id ?? randomBytes(6).toString("base64url"), name: shown, guest: !who.user, flairs: who.user?.flairs ?? [], host, control: host || (!!was?.control && !was.host),
      line, back: back && was ? back : randomBytes(18).toString("base64url"), ip: who.ip, account, say: { left: SAY_BURST, at: this.now() }, act: { left: ACT_BURST, at: this.now() } };
    room.people.set(me.id, me);
    room.empty = 0;
    line.send({ t: "welcome", room: room.id, you: me.id, back: me.back, tape: room.tape, play: room.play, from: room.from, said: room.said, guests: room.guests, people: this.people(room), now: this.now() });
    if (!was) this.note(room, `${shown} joined`, me);
    this.tell(room, { t: "people", people: this.people(room) }, me);
    return [room, me];
  }

  private heard(room: Room, me: Member, m: Record<string, unknown>): void {
    const other = typeof m.id === "string" ? room.people.get(m.id) : undefined;
    if (m.t === "say") {
      const text = typeof m.text === "string" ? m.text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, SAID_LENGTH) : "";
      if (!text) return;
      if (me.guest && room.guests !== "talk") { me.line.send({ t: "note", text: "Only people signed in with destiny.gg can talk in this room." }); return; }
      if (!this.take(me.say, SAY_BURST, SAY_PER_MS)) { me.line.send({ t: "note", text: "Slow down a little: that wasn't sent." }); return; }
      const said: Said = { id: ++room.n, from: me.id, name: me.name, guest: me.guest, flairs: me.flairs, text, ts: this.now() };
      room.said.push(said);
      if (room.said.length > SAID_KEPT) room.said.shift();
      this.tell(room, { t: "said", said });
      return;
    }
    if (!this.take(me.act, ACT_BURST, ACT_PER_MS)) return;
    if (m.t === "play" && me.control) {
      const at = num(m.at, 0, 1e7), t = this.now();
      if (at === null) return;
      // Going back before it moves it; so does skipping ahead in the first two minutes (an intro), or by half a day (a live stream's edge).
      if (at < room.from || (at - placeAt(room.play, t) > 60 && (t - room.fromAt < 120_000 || at - room.from > 43_200))) room.from = at;
      room.play = { at, playing: m.playing === true, rate: num(m.rate, .25, 4) ?? 1, ts: this.now() };
      this.tell(room, { t: "play", play: room.play, from: room.from, by: me.id });
    } else if (m.t === "tape" && me.control) {
      const tape = cleanTape(m.tape);
      if (!tape || tape === room.tape) return;
      const same = tapeKey(tape) === tapeKey(room.tape); // the same one, its start time known now
      room.tape = tape;
      if (!same) {
        room.play = { at: num(m.at, 0, 1e7) ?? 0, playing: false, rate: 1, ts: this.now() };
        room.from = room.play.at; room.fromAt = this.now();
      }
      this.tell(room, { t: "tape", tape, play: room.play, by: me.id });
      if (!same) this.note(room, `${me.name} put on something else`);
    } else if (m.t === "guests" && me.host && isGuests(m.guests) && m.guests !== room.guests) {
      room.guests = m.guests;
      if (m.guests === "no") for (const p of [...room.people.values()]) if (p.guest) this.out(room, p, "members");
      this.tell(room, { t: "people", people: this.people(room), guests: room.guests });
      this.note(room, { talk: "Guests can talk now", watch: "Guests can only watch now: sign in to talk", no: "Only people signed in with destiny.gg can be here now" }[m.guests]);
    } else if (me.host && other && other !== me) {
      if (m.t === "grant" && !other.host) {
        other.control = m.on === true;
        this.note(room, other.control ? `${other.name} can control the video now` : `${other.name} can't control the video any more`);
      } else if (m.t === "host") {
        if (!this.keeper.mayHost(other.account)) { me.line.send({ t: "note", text: `${other.name} can't host: only people signed in with destiny.gg can.` }); return; }
        me.host = false; other.host = other.control = true; // who hands it over keeps control
        this.note(room, `${other.name} is the host now`);
      } else if (m.t === "remove") {
        room.removed.add(other.account ? `a${other.account}` : `i${other.ip}`);
        room.people.delete(other.id);
        other.line.send({ t: "no", why: "removed" });
        other.line.close();
        this.note(room, `${other.name} was removed`);
      } else return;
      this.tell(room, { t: "people", people: this.people(room) });
    }
  }

  private leave(room: Room, me: Member): void {
    room.people.delete(me.id);
    room.left.set(me.back, { id: me.id, name: me.name, ip: me.ip, account: me.account, control: me.control, host: me.host, at: this.now() });
    if (!room.people.size) {
      room.empty = this.now();
      room.play = { ...room.play, at: placeAt(room.play, this.now()), playing: false, ts: this.now() }; // waits where it was
      return;
    }
    this.note(room, `${me.name} left`);
    this.tell(room, { t: "people", people: this.people(room) });
  }

  /** Every few seconds: a host gone for half a minute gives the room to somebody signed in, one with
   * control first. With nobody signed in there, it goes on without a host for an hour, then closes. */
  sweep(): void {
    const t = this.now();
    for (const room of this.rooms.values()) {
      if (!room.people.size) { if (t - room.empty > EMPTY_MS) this.rooms.delete(room.id); continue; }
      for (const [k, l] of room.left) if (t - l.at > EMPTY_MS) room.left.delete(k);
      const all = [...room.people.values()];
      if (all.some((p) => p.host)) { room.hostless = 0; continue; }
      if ([...room.left.values()].some((l) => l.host && t - l.at < 30_000)) continue;
      const can = all.filter((p) => this.keeper.mayHost(p.account)), next = can.find((p) => p.control) ?? can[0];
      if (!next) {
        if (!room.hostless) {
          room.hostless = t;
          this.note(room, "The host is gone. This room closes in an hour unless they come back or somebody signed in joins.");
        } else if (t - room.hostless > HOSTLESS_MS) {
          for (const p of all) this.out(room, p, "hostless");
          this.rooms.delete(room.id);
        }
        continue;
      }
      room.hostless = 0;
      for (const l of room.left.values()) l.host = false;
      next.host = next.control = true;
      this.note(room, `${next.name} is the host now`);
      this.tell(room, { t: "people", people: this.people(room) });
    }
  }

  private people = (room: Room): Person[] => [...room.people.values()].map(({ id, name, guest, flairs, host, control }) => ({ id, name, guest, flairs, host, control }));
  private tell(room: Room, m: object, but?: Member): void { for (const p of room.people.values()) if (p !== but) p.line.send(m); }
  private note(room: Room, text: string, but?: Member): void { this.tell(room, { t: "note", text }, but); }
  private take(b: Bucket, burst: number, per: number): boolean {
    const t = this.now();
    b.left = Math.min(burst, b.left + (t - b.at) / per); b.at = t;
    if (b.left < 1) return false;
    b.left--;
    return true;
  }
}
