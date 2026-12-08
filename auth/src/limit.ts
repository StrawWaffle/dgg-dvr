// How many streams' transcripts a visitor who isn't let in may read: `perHour` different streams per
// IP in any hour. A stream counts once, for an hour after its first file; reading on through it (more
// hour files, seeking around) costs nothing more. Kept in memory: a restart forgets it, which is fine.

const HOUR = 3600_000;
const MAX_IPS = 50_000; // past this the oldest IPs are dropped, so memory stays bounded

export class StreamLimit {
  private seen = new Map<string, Map<string, number>>(); // ip -> stream -> when first read
  /** Turned away since start, by IP: for the admin page. */
  readonly refused = new Map<string, { count: number; last: number }>();
  readonly perHour: number;
  constructor(perHour: number) { this.perHour = perHour; }

  /** May this IP read this stream now? Counts it if so. */
  take(ip: string, stream: string, now = Date.now()): boolean {
    let streams = this.seen.get(ip);
    if (streams) {
      for (const [s, at] of streams) if (now - at >= HOUR) streams.delete(s);
    } else {
      if (this.seen.size >= MAX_IPS) this.prune(now);
      streams = new Map();
    }
    // Map order is insertion order: re-adding keeps the newest IPs last.
    this.seen.delete(ip);
    this.seen.set(ip, streams);
    if (streams.has(stream)) return true;
    if (streams.size >= this.perHour) {
      const r = this.refused.get(ip) ?? { count: 0, last: 0 };
      r.count++; r.last = now;
      this.refused.set(ip, r);
      if (this.refused.size > 1000) this.refused.delete(this.refused.keys().next().value!);
      return false;
    }
    streams.set(stream, now);
    return true;
  }

  /** Streams this IP has used in the past hour. */
  used(ip: string, now = Date.now()): number {
    let n = 0;
    for (const at of this.seen.get(ip)?.values() ?? []) if (now - at < HOUR) n++;
    return n;
  }

  private prune(now: number) {
    for (const [ip, streams] of this.seen) {
      for (const [s, at] of streams) if (now - at >= HOUR) streams.delete(s);
      if (!streams.size) this.seen.delete(ip);
    }
    // Still full: drop the least recently seen.
    for (const ip of this.seen.keys()) { if (this.seen.size < MAX_IPS * 0.9) break; this.seen.delete(ip); }
  }
}
