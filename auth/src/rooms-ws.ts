// The rooms' WebSocket, GET <base>/room, on the same server and port as everything else here.
import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer } from "ws";
import { SESSION_COOKIE, viewerFor } from "./auth.ts";
import type { Db } from "./db.ts";
import type { Env } from "./env.ts";
import { Rooms } from "./rooms.ts";

const PER_IP = 30; // connections: a household or a campus, not a flood

const cookie = (req: IncomingMessage, name: string) =>
  (req.headers.cookie ?? "").split(";").map((s) => s.trim()).find((s) => s.startsWith(name + "="))?.slice(name.length + 1);

/** Only this site's own pages: a browser always sends the page's Origin with a WebSocket. */
export function ownPage(req: IncomingMessage): boolean {
  try { return new URL(req.headers.origin ?? "").host === (req.headers["x-forwarded-host"] ?? req.headers.host); } catch { return false; }
}

export function serveRooms(server: Server, { db, env }: { db: Db; env: Env }, rooms: Rooms): Rooms {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });
  const open = new Map<string, number>();
  server.on("upgrade", (req, socket, head) => {
    const ip = String(req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "unknown");
    const end = (status: string) => { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (new URL(req.url ?? "/", "http://x").pathname !== `${env.base}/room`) return end("404 Not Found");
    if (!ownPage(req)) return end("403 Forbidden");
    if ((open.get(ip) ?? 0) >= PER_IP) return end("429 Too Many Requests");
    wss.handleUpgrade(req, socket, head, (ws) => {
      open.set(ip, (open.get(ip) ?? 0) + 1);
      const v = viewerFor(db, env, cookie(req, SESSION_COOKIE));
      const conn = rooms.join(
        { send: (m) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); }, close: () => ws.close() },
        { ip, user: v && { dggId: v.dggId, username: v.username, flairs: v.flairs } });
      let alive = true;
      const beat = setInterval(() => { if (!alive) { ws.terminate(); return; } alive = false; ws.ping(); }, 30_000);
      ws.on("pong", () => { alive = true; });
      ws.on("message", (data) => { alive = true; let m: unknown; try { m = JSON.parse(String(data)); } catch { return; } conn.message(m); });
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearInterval(beat);
        const n = (open.get(ip) ?? 1) - 1;
        if (n > 0) open.set(ip, n); else open.delete(ip);
        conn.gone();
      });
    });
  });
  setInterval(() => rooms.sweep(), 10_000).unref();
  return rooms;
}
