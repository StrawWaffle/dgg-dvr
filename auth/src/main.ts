import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { readEnv } from "./env.ts";

const env = readEnv();
const db = openDb(env.dbPath);
const app = createApp({ db, env });
serve({ fetch: app.fetch, port: env.port }, (info) => console.log(`dgg-dvr auth on :${info.port}${env.base}`));
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { db.close(); process.exit(0); });
