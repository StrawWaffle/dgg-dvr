// destiny.gg sign-in (as dgg-against-malaria's server/src/auth/dgg.ts), sessions, and who's let in.
// destiny.gg's code challenge is not PKCE: base64(sha256hex(verifier + sha256hex(secret))), where
// the outer Base64 encodes the hex characters themselves.
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db.ts";
import type { Env } from "./env.ts";

const LOGIN_TTL_MS = 5 * 60_000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
export const SESSION_COOKIE = "dvr_session";

export class SignInError extends Error {}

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

/** The address to send the browser to. */
export function startSignIn(db: Db, env: Env, next: string, now = Date.now()): string {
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
  return url.toString();
}

/** Checks the state, trades the code for a token, asks destiny.gg who it is, starts a session. */
export async function finishSignIn(db: Db, env: Env, code: string, state: string, http: typeof fetch = fetch, now = Date.now()) {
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
  const info = (await infoRes.json().catch(() => null)) as { username?: unknown; userId?: unknown } | null;
  const username = typeof info?.username === "string" ? info.username.trim() : "";
  const dggId = typeof info?.userId === "number" || typeof info?.userId === "string" ? String(info.userId) : "";
  if (!infoRes.ok || !username || !dggId) throw new SignInError("destiny.gg sent back a profile this site can't read.");

  db.prepare(`INSERT INTO users (dgg_id, username, first_seen, last_seen) VALUES (?, ?, ?, ?)
              ON CONFLICT(dgg_id) DO UPDATE SET username = excluded.username, last_seen = excluded.last_seen`)
    .run(dggId, username, now, now);
  const sessionToken = token();
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
  db.prepare("INSERT INTO sessions (token_hash, dgg_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(sha256hex(sessionToken), dggId, now, now + SESSION_TTL_MS);
  bind(db, dggId, username);
  return { sessionToken, next: pending.next, username };
}

/** A whitelist entry added by this name and not yet bound to an account: bound to this one. */
function bind(db: Db, dggId: string, username: string): void {
  if (db.prepare("SELECT 1 FROM whitelist WHERE dgg_id = ?").get(dggId)) return;
  db.prepare(`UPDATE whitelist SET dgg_id = ? WHERE id = (
                SELECT id FROM whitelist WHERE dgg_id IS NULL AND username_lower = ? ORDER BY id LIMIT 1)`)
    .run(dggId, username.toLowerCase());
}

export interface Viewer { dggId: string; username: string; allowed: boolean; admin: boolean }

/** Who a session belongs to and what they may do, right now (a removal counts at once). */
export function viewerFor(db: Db, env: Env, sessionToken: string | undefined, now = Date.now()): Viewer | null {
  if (!sessionToken) return null;
  const row = db.prepare(`SELECT u.dgg_id AS dggId, u.username AS username FROM sessions s JOIN users u ON u.dgg_id = s.dgg_id
                          WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256hex(sessionToken), now) as
    { dggId: string; username: string } | undefined;
  if (!row) return null;
  const admin = env.admins.has(row.username.toLowerCase());
  // Added to the list after signing in: bind now rather than at the next sign-in.
  bind(db, row.dggId, row.username);
  const listed = !!db.prepare("SELECT 1 FROM whitelist WHERE dgg_id = ?").get(row.dggId);
  return { ...row, admin, allowed: admin || listed };
}

export function endSession(db: Db, sessionToken: string | undefined): void {
  if (sessionToken) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256hex(sessionToken));
}
