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
  /** destiny.gg usernames that run the admin page (lower case). */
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
}

export function readEnv(e: NodeJS.ProcessEnv = process.env): Env {
  const dggOrigin = e.DGG_ORIGIN?.trim() || "https://www.destiny.gg";
  const env: Env = {
    clientId: e.DGG_CLIENT_ID?.trim() ?? "",
    clientSecret: e.DGG_CLIENT_SECRET?.trim() ?? "",
    redirectUri: e.DGG_REDIRECT_URI?.trim() || "https://strawwaffle.dev/dgg-dvr/auth/callback",
    dggOrigin,
    authorizeOrigin: e.DGG_AUTHORIZE_ORIGIN?.trim() || dggOrigin,
    admins: new Set((e.ADMIN_USERNAMES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)),
    base: (e.BASE_PATH?.trim() || "/dgg-dvr/auth").replace(/\/$/, ""),
    dbPath: e.DB_PATH?.trim() || "/data/auth.db",
    port: Number(e.PORT || 8080),
    secureCookie: e.INSECURE_COOKIE !== "1",
    streamsPerHour: Number(e.STREAMS_PER_HOUR || 20),
    ingestToken: e.LIVE_INGEST_TOKEN?.trim() ?? "",
  };
  if (env.ingestToken && env.ingestToken.length < 32) throw new Error("LIVE_INGEST_TOKEN must be at least 32 characters");
  // A stand-in provider is for local testing only: never with real cookies.
  if (env.secureCookie && new URL(env.dggOrigin).hostname !== "www.destiny.gg") {
    throw new Error("DGG_ORIGIN other than www.destiny.gg needs INSECURE_COOKIE=1 (local testing only)");
  }
  return env;
}

export const signInOn = (env: Env) => !!(env.clientId && env.clientSecret);
