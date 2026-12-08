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
  `);
  return db;
}
