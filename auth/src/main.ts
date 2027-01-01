import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { readEnv } from "./env.ts";
import { Bans } from "./bans.ts";
import { Rooms } from "./rooms.ts";
import { serveRooms } from "./rooms-ws.ts";
import type { Server } from "node:http";

const env = readEnv();
const db = openDb(env.dbPath);
const bans = new Bans(db);
const rooms = new Rooms(Date.now, bans);
const app = createApp({ db, env, rooms, bans });
const server = serve({ fetch: app.fetch, port: env.port }, (info) => console.log(`dgg-dvr auth on :${info.port}${env.base}`));
serveRooms(server as Server, { db, env }, rooms);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { db.close(); process.exit(0); });
