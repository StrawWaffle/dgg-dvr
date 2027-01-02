// SQLite (node:sqlite): who signed in, the whitelist, sessions, sign-ins in progress.
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    -- Everyone who has signed in, by destiny.gg's user id (names can change).
    CREATE TABLE IF NOT EXISTS users (
      dgg_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );
    -- Who may search. Added by username; the first sign-in under that name binds
    -- the entry to that account's id, which is what counts from then on.
    CREATE TABLE IF NOT EXISTS whitelist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,          -- as typed, for showing
      username_lower TEXT NOT NULL,
      dgg_id TEXT UNIQUE,              -- set at the first sign-in
      note TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'search', -- 'search', or 'editor': also the tagging page (tag.ts)
      added_by TEXT NOT NULL,
      added_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS whitelist_name ON whitelist(username_lower);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      dgg_id TEXT NOT NULL REFERENCES users(dgg_id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth_states (
      state_hash TEXT PRIMARY KEY,
      verifier TEXT NOT NULL,
      next TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    -- Live transcripts (live.ts): streams the home server's worker follows, and their lines,
    -- one per caption piece. For admins; Destiny's also for LWOD editors (tag.ts).
    CREATE TABLE IF NOT EXISTS live_streams (
      id TEXT PRIMARY KEY,             -- "<platform>-<recording>", e.g. kick-01a28aa6-...
      platform TEXT NOT NULL,
      channel TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      start INTEGER,                   -- unix seconds the recording starts at; lines' t count from it
      source TEXT NOT NULL DEFAULT '', -- why it's followed: destiny, embed
      rank INTEGER,                    -- its place among chat's embeds when last seen
      live INTEGER NOT NULL DEFAULT 1,
      first_seen INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      ended_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS live_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, -- the "since" cursor; a piece sent again gets a new id
      stream TEXT NOT NULL REFERENCES live_streams(id) ON DELETE CASCADE,
      piece INTEGER NOT NULL,
      t REAL NOT NULL,                 -- seconds into the recording
      text TEXT NOT NULL,
      w TEXT,                          -- each word's time, tenths of a second from t, comma-separated
      received INTEGER NOT NULL,
      UNIQUE (stream, piece)
    );
    CREATE INDEX IF NOT EXISTS live_lines_stream ON live_lines(stream, piece);
    -- Rows suggested for the LWOD sheet (suggest.ts), a stream's latest set as sent.
    CREATE TABLE IF NOT EXISTS live_suggest (
      stream TEXT PRIMARY KEY REFERENCES live_streams(id) ON DELETE CASCADE,
      upto REAL NOT NULL,              -- seconds into the recording the rows reach
      rows TEXT NOT NULL,              -- JSON: suggest.ts's Suggestion[]
      updated INTEGER NOT NULL
    );
    -- Personal tokens for the admin API (scripts, agents). Only the hash is kept.
    CREATE TABLE IF NOT EXISTS api_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      owner TEXT NOT NULL,             -- the admin's username, lower case, as made (for showing)
      owner_id TEXT,                   -- their destiny.gg user id; the token works while that account is an admin
      created_at INTEGER NOT NULL,
      last_used INTEGER
    );
    -- Accounts that may not make or host rooms, or not be in any (bans.ts), by an admin's choice.
    CREATE TABLE IF NOT EXISTS room_bans (
      dgg_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,          -- as it was then, for showing
      level TEXT NOT NULL,             -- 'host', or 'join': not in any room
      note TEXT NOT NULL DEFAULT '',
      added_by TEXT NOT NULL,
      added_at INTEGER NOT NULL
    );
    -- Connections kept out of rooms: a keyed hash of the IP address, never the address.
    CREATE TABLE IF NOT EXISTS room_ip_bans (
      hash TEXT PRIMARY KEY,
      who TEXT NOT NULL,               -- the name they went by, or what the admin called it
      note TEXT NOT NULL DEFAULT '',
      added_by TEXT NOT NULL,
      added_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    -- Kick VODs somebody had looked up (app.ts), until Kick deletes them: then anyone may open them. Not who asked.
    CREATE TABLE IF NOT EXISTS kick_videos (
      id TEXT PRIMARY KEY,             -- the page's: kick.com/<channel>/videos/<id>
      recording TEXT NOT NULL,         -- the playlist's own id, what short links use
      channel TEXT NOT NULL,
      src TEXT NOT NULL,
      start INTEGER,
      title TEXT NOT NULL,
      exp INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS kick_videos_recording ON kick_videos(recording);
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);
  // Tokens made before owner_id: tied to the account that signed in under that name.
  const cols = db.prepare("PRAGMA table_info(api_tokens)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "owner_id")) {
    db.exec(`ALTER TABLE api_tokens ADD COLUMN owner_id TEXT;
             UPDATE api_tokens SET owner_id = (SELECT u.dgg_id FROM users u WHERE lower(u.username) = api_tokens.owner);`);
  }
  // Columns added since (25 Dec 2026).
  const add = (table: string, column: string, type: string) => {
    const have = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!have.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  add("whitelist", "role", "TEXT NOT NULL DEFAULT 'search'");
  add("live_lines", "w", "TEXT");
  add("live_lines", "via", "TEXT NOT NULL DEFAULT ''"); // 'whisper': kept when Kick's caption for the piece comes (again)
  add("users", "flairs", "TEXT NOT NULL DEFAULT ''"); // as destiny.gg names them (flair13 …), at the last sign-in: a room's chat shows them
  return db;
}
