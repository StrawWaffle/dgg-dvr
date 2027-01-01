// Who may not make rooms, or may not be in any (rooms.ts), by an admin's choice: an account, or the
// connection somebody came from, for people who aren't signed in. An IP address is never written down:
// what's kept is a keyed hash of it (of its first half for IPv6, which is what a household gets), which
// says "the same one again" and nothing else. IP bans end by themselves, as addresses change hands.
import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { Db } from "./db.ts";

export type Level = "host" | "join";
export const DAY = 86400_000;

/** What counts as one connection: an IPv4 address, or an IPv6 address's /64. Null for anything else. */
export function ipBlock(ip: string): string | null {
  const s = ip.trim().replace(/^::ffff:(?=\d+\.)/i, "");
  if (isIP(s) === 4) return s;
  if (isIP(s) !== 6) return null;
  const [head, tail] = s.toLowerCase().split("%")[0]!.split("::"), a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  const all = s.includes("::") ? [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b] : a;
  return all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

export class Bans {
  private db: Db;
  private now: () => number;
  private key: string;
  constructor(db: Db, now: () => number = Date.now) {
    this.db = db; this.now = now;
    db.prepare("INSERT OR IGNORE INTO kv (k, v) VALUES ('ip_key', ?)").run(randomBytes(32).toString("base64url"));
    this.key = (db.prepare("SELECT v FROM kv WHERE k = 'ip_key'").get() as { v: string }).v;
  }
  private hash = (block: string) => createHmac("sha256", this.key).update(block).digest("base64url").slice(0, 22);

  /** May this account make or host rooms? */
  mayHost(account: string | null): boolean { return !!account && !this.db.prepare("SELECT 1 FROM room_bans WHERE dgg_id = ?").get(account); }
  /** May this person be in a room at all? */
  mayJoin(account: string | null, ip: string): boolean {
    if (account && this.db.prepare("SELECT 1 FROM room_bans WHERE dgg_id = ? AND level = 'join'").get(account)) return false;
    const block = ipBlock(ip);
    return !block || !this.db.prepare("SELECT 1 FROM room_ip_bans WHERE hash = ? AND expires_at > ?").get(this.hash(block), this.now());
  }
  banAccount(dggId: string, username: string, level: Level, note: string, by: string): void {
    this.db.prepare(`INSERT INTO room_bans (dgg_id, username, level, note, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(dgg_id) DO UPDATE SET username = excluded.username, level = excluded.level, note = excluded.note, added_by = excluded.added_by, added_at = excluded.added_at`)
      .run(dggId, username, level, note, by, this.now());
  }
  /** False when it isn't an IP address. who: what to call it in the list, as the address isn't kept. */
  banIp(ip: string, who: string, days: number, note: string, by: string): boolean {
    const block = ipBlock(ip);
    if (!block) return false;
    this.db.prepare(`INSERT INTO room_ip_bans (hash, who, note, added_by, added_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(hash) DO UPDATE SET who = excluded.who, note = excluded.note, added_by = excluded.added_by, added_at = excluded.added_at, expires_at = excluded.expires_at`)
      .run(this.hash(block), who, note, by, this.now(), this.now() + days * DAY);
    return true;
  }
  lift(what: { dggId?: string; hash?: string }): void {
    if (what.dggId) this.db.prepare("DELETE FROM room_bans WHERE dgg_id = ?").run(what.dggId);
    if (what.hash) this.db.prepare("DELETE FROM room_ip_bans WHERE hash = ?").run(what.hash);
  }
  list() {
    this.db.prepare("DELETE FROM room_ip_bans WHERE expires_at <= ?").run(this.now());
    return {
      accounts: this.db.prepare(`SELECT b.dgg_id AS dggId, b.username, u.username AS current, b.level, b.note, b.added_by AS addedBy, b.added_at AS addedAt
        FROM room_bans b LEFT JOIN users u ON u.dgg_id = b.dgg_id ORDER BY b.added_at DESC`).all(),
      ips: this.db.prepare("SELECT hash, who, note, added_by AS addedBy, added_at AS addedAt, expires_at AS expiresAt FROM room_ip_bans ORDER BY added_at DESC").all(),
    };
  }
}
