// Settings, from the environment (the stack's .env on the VPS).

export interface Env {
  /** destiny.gg OAuth application: its own destiny.gg account (OAUTH-APPS.md in the workspace).
   * Empty: sign-in is off (the file guard still works; nobody gets the search). */
  clientId: string;
  clientSecret: string;
  /** Registered with the app: https://strawwaffle.dev/dgg-dvr/auth/callback */
  redirectUri: string;
  /** Where the server asks for tokens and the profile. */
  dggOrigin: string;
  /** Where the browser is sent to sign in; differs only with a local stand-in. */
  authorizeOrigin: string;
  /** destiny.gg user ids (/api/userinfo's userId, which a rename doesn't change) that run the admin
   * page: ADMIN_DGG_USER_IDS. When set, this alone decides who is an admin. */
  adminIds: Set<string>;
  /** The old setting, destiny.gg usernames (lower case): ADMIN_USERNAMES. Only used while
   * ADMIN_DGG_USER_IDS is empty, with a warning, so a deploy before the ids are set locks nobody out.
   * A name can be renamed away and taken by someone else, so ids are what to set. */
  admins: Set<string>;
  /** The path everything here is under, as Caddy forwards it. */
  base: string;
  dbPath: string;
  port: number;
  /** Cookies over https only; off just for local testing over http. */
  secureCookie: boolean;
  /** Visitors who aren't let in may read this many streams' transcripts an hour, per IP. */
  streamsPerHour: number;
  /** The home server's live-caption worker sends lines with this as its Bearer token
   * (LIVE_INGEST_TOKEN). Empty: nothing can be sent. */
  ingestToken: string;
  /** Where the home server looks up a Kick VOD's page (dgg-dvr's scripts/kick_live.py), asked with ingestToken. */
  kickLookup: string;
  /** Kick VODs an account may have looked up an hour. */
  kickPerHour: number;
}

export function readEnv(e: NodeJS.ProcessEnv = process.env, warn: (msg: string) => void = console.warn): Env {
  const dggOrigin = e.DGG_ORIGIN?.trim() || "https://www.destiny.gg";
  const env: Env = {
    clientId: e.DGG_CLIENT_ID?.trim() ?? "",
    clientSecret: e.DGG_CLIENT_SECRET?.trim() ?? "",
    redirectUri: e.DGG_REDIRECT_URI?.trim() || "https://strawwaffle.dev/dgg-dvr/auth/callback",
    dggOrigin,
    authorizeOrigin: e.DGG_AUTHORIZE_ORIGIN?.trim() || dggOrigin,
    adminIds: new Set(),
    admins: new Set(list(e.ADMIN_USERNAMES).map((s) => s.toLowerCase())),
    base: (e.BASE_PATH?.trim() || "/dgg-dvr/auth").replace(/\/$/, ""),
    dbPath: e.DB_PATH?.trim() || "/data/auth.db",
    port: Number(e.PORT || 8080),
    secureCookie: e.INSECURE_COOKIE !== "1",
    streamsPerHour: Number(e.STREAMS_PER_HOUR || 20),
    ingestToken: e.LIVE_INGEST_TOKEN?.trim() ?? "",
    kickLookup: e.KICK_LOOKUP_URL?.trim() || "https://dgg-dvr-stremio.strawwaffle.dev/kick-video",
    kickPerHour: Number(e.KICK_PER_HOUR || 10),
  };
  for (const id of list(e.ADMIN_DGG_USER_IDS)) {
    if (/^\d{1,20}$/.test(id)) env.adminIds.add(id);
    else warn(`ADMIN_DGG_USER_IDS: "${id}" isn't a destiny.gg user id (digits only); ignored`);
  }
  if (env.adminIds.size && env.admins.size) {
    warn("ADMIN_USERNAMES is ignored: ADMIN_DGG_USER_IDS is set and decides who is an admin. Remove ADMIN_USERNAMES.");
  } else if (env.admins.size) {
    warn("Admins are picked by username (ADMIN_USERNAMES), which a renamed-away name's next owner would inherit. " +
      "Set ADMIN_DGG_USER_IDS to their destiny.gg user ids (the admin page shows each account's id).");
  }
  if (env.ingestToken && env.ingestToken.length < 32) throw new Error("LIVE_INGEST_TOKEN must be at least 32 characters");
  // A stand-in provider is for local testing only: never with real cookies.
  if (env.secureCookie && new URL(env.dggOrigin).hostname !== "www.destiny.gg") {
    throw new Error("DGG_ORIGIN other than www.destiny.gg needs INSECURE_COOKIE=1 (local testing only)");
  }
  return env;
}

const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Whether this destiny.gg account is an admin: by its id when ADMIN_DGG_USER_IDS is set, otherwise
 * (the old setting) by its current username. */
export function isAdmin(env: Env, dggId: string, username: string): boolean {
  return env.adminIds.size ? env.adminIds.has(dggId) : env.admins.has(username.toLowerCase());
}

export const signInOn = (env: Env) => !!(env.clientId && env.clientSecret);
