// destiny.gg sign-in (as dgg-against-malaria's server/src/auth/dgg.ts), sessions, and who's let in.
// destiny.gg's code challenge is not PKCE: base64(sha256hex(verifier + sha256hex(secret))), where
// the outer Base64 encodes the hex characters themselves.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.ts";
import { isAdmin, type Env } from "./env.ts";

const LOGIN_TTL_MS = 5 * 60_000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
export const SESSION_COOKIE = "dvr_session";
/** Holds the sign-in's state in the browser that started it, so a callback only completes there
 * (someone else's link to /callback can't sign this browser in as them). */
export const STATE_COOKIE = "dvr_oauth_state";
export const STATE_TTL_S = LOGIN_TTL_MS / 1000;

export class SignInError extends Error {}

const sameString = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const sha256hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const token = (bytes = 32) => randomBytes(bytes).toString("base64url");

export function codeChallenge(verifier: string, secret: string): string {
  return Buffer.from(sha256hex(verifier + sha256hex(secret)), "utf8").toString("base64");
}

/** Where to go after signing in: a path under the DVR, or nothing. Keeps `next` from leaving the site. */
export function safeNext(next: string | undefined | null): string {
  if (!next || next.length > 512) return "";
  if (!next.startsWith("/dgg-dvr/") || next.includes("//") || /[\u0000-\u001f\\]/.test(next)) return "";
  return next;
}

/** The address to send the browser to, and the state to keep in its cookie (STATE_COOKIE). */
export function startSignIn(db: Db, env: Env, next: string, now = Date.now()): { url: string; state: string } {
  const state = token();
  const verifier = token(48);
  db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").run(now);
  db.prepare("INSERT INTO oauth_states (state_hash, verifier, next, expires_at) VALUES (?, ?, ?, ?)")
    .run(sha256hex(state), verifier, safeNext(next), now + LOGIN_TTL_MS);
  const url = new URL("/oauth/authorize", env.authorizeOrigin);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.clientId);
  url.searchParams.set("redirect_uri", env.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge(verifier, env.clientSecret));
  url.searchParams.set("code_challenge_method", "S256");
  return { url: url.toString(), state };
}

/** Checks the state, trades the code for a token, asks destiny.gg who it is, starts a session. */
export async function finishSignIn(db: Db, env: Env, code: string, state: string, browserState: string | undefined,
                                   http: typeof fetch = fetch, now = Date.now()) {
  if (!browserState || !sameString(browserState, state)) throw new SignInError("This sign-in was started in another browser. Try again.");
  const pending = db.prepare("DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING verifier, next")
    .get(sha256hex(state), now) as { verifier: string; next: string } | undefined;
  if (!pending) throw new SignInError("This sign-in expired or was already used. Try again.");

  const tokenUrl = new URL("/oauth/token", env.dggOrigin);
  tokenUrl.searchParams.set("grant_type", "authorization_code");
  tokenUrl.searchParams.set("code", code);
  tokenUrl.searchParams.set("client_id", env.clientId);
  tokenUrl.searchParams.set("redirect_uri", env.redirectUri);
  tokenUrl.searchParams.set("code_verifier", pending.verifier);
  const tokenRes = await http(tokenUrl, { signal: AbortSignal.timeout(8_000) });
  const tok = (await tokenRes.json().catch(() => null)) as { access_token?: unknown } | null;
  if (!tokenRes.ok || typeof tok?.access_token !== "string" || !tok.access_token) throw new SignInError("destiny.gg couldn't complete the sign-in.");

  const infoUrl = new URL("/api/userinfo", env.dggOrigin);
  infoUrl.searchParams.set("token", tok.access_token);
  const infoRes = await http(infoUrl, { signal: AbortSignal.timeout(8_000) });
  const info = (await infoRes.json().catch(() => null)) as { username?: unknown; userId?: unknown; features?: unknown } | null;
  const username = typeof info?.username === "string" ? info.username.trim() : "";
  const dggId = typeof info?.userId === "number" || typeof info?.userId === "string" ? String(info.userId) : "";
  if (!infoRes.ok || !username || !dggId) throw new SignInError("destiny.gg sent back a profile this site can't read.");

  db.prepare(`INSERT INTO users (dgg_id, username, first_seen, last_seen, flairs) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(dgg_id) DO UPDATE SET username = excluded.username, last_seen = excluded.last_seen, flairs = excluded.flairs`)
    .run(dggId, username, now, now, cleanFlairs(info?.features).join(" "));
  const sessionToken = token();
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
  db.prepare("INSERT INTO sessions (token_hash, dgg_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(sha256hex(sessionToken), dggId, now, now + SESSION_TTL_MS);
  bind(db, dggId, username);
  if (!env.adminIds.size && isAdmin(env, dggId, username)) {
    console.warn(`admin by username: ${username} is destiny.gg user id ${dggId}; put it in ADMIN_DGG_USER_IDS`);
  }
  return { sessionToken, next: pending.next, username };
}

/** What chat shows beside a name, from destiny.gg's features: its flairs and roles, nothing else it might send. */
export const cleanFlairs = (features: unknown): string[] =>
  [...new Set((Array.isArray(features) ? features : []).filter((f): f is string => typeof f === "string" && /^(flair\d{1,4}|admin|moderator|vip|bot|subscriber)$/.test(f)))].slice(0, 40);

/** A whitelist entry added by this name and not yet bound to an account: bound to this one. */
function bind(db: Db, dggId: string, username: string): void {
  if (db.prepare("SELECT 1 FROM whitelist WHERE dgg_id = ?").get(dggId)) return;
  db.prepare(`UPDATE whitelist SET dgg_id = ? WHERE id = (
                SELECT id FROM whitelist WHERE dgg_id IS NULL AND username_lower = ? ORDER BY id LIMIT 1)`)
    .run(dggId, username.toLowerCase());
}

/** allowed: the transcript search (Destiny's streams). editor: also the tagging page (tag.ts). */
export interface Viewer { dggId: string; username: string; flairs: string[]; allowed: boolean; editor: boolean; admin: boolean }

/** Who a session belongs to and what they may do, right now (a removal counts at once). */
export function viewerFor(db: Db, env: Env, sessionToken: string | undefined, now = Date.now()): Viewer | null {
  if (!sessionToken) return null;
  const row = db.prepare(`SELECT u.dgg_id AS dggId, u.username AS username, u.flairs AS flairs FROM sessions s JOIN users u ON u.dgg_id = s.dgg_id
                          WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256hex(sessionToken), now) as
    { dggId: string; username: string; flairs: string } | undefined;
  if (!row) return null;
  const admin = isAdmin(env, row.dggId, row.username);
  // Added to the list after signing in: bind now rather than at the next sign-in.
  bind(db, row.dggId, row.username);
  const listed = db.prepare("SELECT role FROM whitelist WHERE dgg_id = ?").get(row.dggId) as { role: string } | undefined;
  return { ...row, flairs: row.flairs.split(" ").filter(Boolean), admin, allowed: admin || !!listed, editor: admin || listed?.role === "editor" };
}

export function endSession(db: Db, sessionToken: string | undefined): void {
  if (sessionToken) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256hex(sessionToken));
}
