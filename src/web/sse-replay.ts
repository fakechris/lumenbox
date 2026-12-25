/** Bounded SSE transport; durable task/transcript readers remain the source of history. */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

interface Frame<E> { seq: number; event: E; text: string; bytes: number }
interface Client<E> {
  allowed: (event: E) => boolean;
  ping: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  drain: () => void;
  opened: number;
  pending: Frame<E>[];
  bytes: number;
  stalls: number;
}
export class SseReplay<E> {
  readonly epoch = randomUUID();
  private seq = 0;
  private bytes = 0;
  private readonly frames: Frame<E>[] = [];
  private readonly clients = new Map<ServerResponse, Client<E>>();
  constructor(private readonly limits = { events: 512, bytes: 1024 * 1024 }, private readonly log: (line: string) => void = () => {}, private readonly drainMs = 15_000) {}
  get size(): number { return this.clients.size; }
  get cursor(): string { return `${this.epoch}:${this.seq}`; }

  publish(event: E): void {
    const json = JSON.stringify(event);
    const text = `id: ${this.epoch}:${++this.seq}\ndata: ${json}\n\n`;
    const frame = { seq: this.seq, event: JSON.parse(json) as E, text, bytes: Buffer.byteLength(text) };
    this.frames.push(frame); this.bytes += frame.bytes;
    while (this.frames.length > this.limits.events || this.bytes > this.limits.bytes) this.bytes -= this.frames.shift()!.bytes;
    for (const [res, client] of this.clients) {
      try {
        if (!client.allowed(frame.event)) continue;
        if (!client.deadline) this.write(res, client, text, this.kind(frame), frame.bytes);
        else if (client.pending.length >= this.limits.events || client.bytes + frame.bytes > this.limits.bytes) this.drop(res, "overflow");
        else { client.pending.push(frame); client.bytes += frame.bytes; }
      } catch { this.drop(res, "delivery-error"); }
    }
  }

  catchUp(cursor: string | undefined, allowed: (event: E) => boolean): { reset: boolean; frames: string[] } {
    if (cursor === undefined) return { reset: false, frames: [] };
    const match = /^(.*):(\d+)$/.exec(cursor), seq = match ? Number(match[2]) : NaN;
    const earliest = this.frames[0]?.seq ?? this.seq + 1;
    if (match?.[1] !== this.epoch || !Number.isSafeInteger(seq) || seq < earliest - 1 || seq > this.seq) return { reset: true, frames: [] };
    return { reset: false, frames: this.frames.filter(frame => frame.seq > seq && allowed(frame.event)).map(frame => frame.text) };
  }

  connect(req: IncomingMessage, res: ServerResponse, allowed: (event: E) => boolean): void {
    const header = req.headers["last-event-id"];
    const replay = this.catchUp(typeof header === "string" ? header : undefined, allowed);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const ping = setInterval(() => {
      if (!client.deadline) this.write(res, client, ": ping\n\n", "ping", 8);
    }, 20_000);
    const client: Client<E> = { allowed, ping: ping.unref(), opened: Date.now(), pending: [], bytes: 0, stalls: 0, drain: () => this.resume(res, client) };
    this.clients.set(res, client);
    res.once("close", () => this.remove(res, "closed"));
    res.on("error", () => this.drop(res, "stream-error"));
    const text = ": connected\n\n" + (replay.reset
      ? `id: ${this.cursor}\ndata: {"type":"reset"}\n\n`
      : replay.frames.join("") + `id: ${this.cursor}\nevent: checkpoint\ndata: {}\n\n`);
    const bytes = Buffer.byteLength(text);
    if (header !== undefined) this.log(`[sse] reconnect reset=${replay.reset} frames=${replay.frames.length} bytes=${bytes}`);
    this.write(res, client, text, "connect", bytes);
  }

  close(): void {
    for (const res of this.clients.keys()) { this.remove(res, "shutdown"); res.end(); }
  }

  private kind(frame: Frame<E>): string {
    const type = (frame.event as { type?: unknown } | null)?.type;
    return typeof type === "string" && /^[a-z_]{1,48}$/.test(type) ? type : "event";
  }

  // A false write accepted this frame. Only later frames wait, bounded independently for each viewer.
  private write(res: ServerResponse, client: Client<E>, text: string, kind: string, bytes: number): void {
    try {
      if (res.writableEnded || res.destroyed) { this.remove(res, "closed"); return; }
      if (res.write(text) || !this.clients.has(res)) return;
      client.deadline = setTimeout(() => this.drop(res, "drain-timeout"), this.drainMs).unref();
      res.once("drain", client.drain);
      if (++client.stalls === 1) this.log(`[sse] pressure kind=${kind} bytes=${bytes} buffered=${res.writableLength} limit=${res.writableHighWaterMark}`);
    } catch { this.drop(res, "write-error"); }
  }

  private resume(res: ServerResponse, client: Client<E>): void {
    clearTimeout(client.deadline);
    client.deadline = undefined;
    try {
      while (client.pending.length && !client.deadline) {
        const frame = client.pending.shift()!;
        client.bytes -= frame.bytes;
        // Permissions may have changed during the wait.
        if (client.allowed(frame.event)) this.write(res, client, frame.text, this.kind(frame), frame.bytes);
      }
    } catch { this.drop(res, "delivery-error"); }
  }

  private drop(res: ServerResponse, reason: string): void {
    this.remove(res, reason);
    res.destroy();
  }

  private remove(res: ServerResponse, reason: string): void {
    const client = this.clients.get(res);
    if (!client) return;
    this.clients.delete(res);
    clearInterval(client.ping);
    clearTimeout(client.deadline);
    res.off("drain", client.drain);
    client.pending.length = 0;
    this.log(`[sse] ${reason} ageMs=${Date.now() - client.opened} stalls=${client.stalls} queuedBytes=${client.bytes} buffered=${res.writableLength} limit=${res.writableHighWaterMark}`);
  }
}
