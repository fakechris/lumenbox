/**
 * Where a file a person sends from the page waits on its way into the sandbox (INV-2492): on this installation's disk, never
 * whole in the server's memory. The request body streams into `<home>/uploads/<random>.part`, counted as it comes: past the
 * file's cap the stream is cut and the file removed. The file is removed as soon as it has gone into the sandbox, and on a
 * failure or a cancel; what a crash leaves is removed when the spool starts and whenever a file in it is older than a day.
 *
 * The disk is bounded per installation: an upload reserves its declared length (or the cap, when none is declared) before
 * a byte is written, and is refused while the reservations would pass `budget`.
 */
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const DAY_MS = 24 * 60 * 60_000;

export type Spooled = { path: string; size: number; head: Buffer; release(): void };
export type SpoolRefusal = "upload-too-large" | "uploads-busy" | "upload-cancelled";

export class UploadSpool {
  private reserved = 0;
  private readonly live = new Set<string>();

  constructor(private readonly dir: string, private readonly budget: number, private readonly log: (line: string) => void = () => {}) {
    mkdirSync(dir, { recursive: true });
    this.sweep(0); // nothing is in flight before the server starts: whatever is here was left by a crash
  }

  /** Bytes reserved by uploads in flight. */
  get inFlight(): number { return this.reserved; }

  /** Removes spooled files older than `age` that no upload holds. */
  sweep(age = DAY_MS): void {
    const now = Date.now();
    for (const name of readdirSync(this.dir)) {
      const path = join(this.dir, name);
      if (this.live.has(path)) continue;
      try { if (now - statSync(path).mtimeMs >= age) rmSync(path, { force: true }); } catch { /* gone already */ }
    }
  }

  /**
   * The body into one file, at most `cap` bytes: the file, its size and its first bytes (what a picture is checked by), and
   * `release()`, which removes it and gives its reservation back — always called, whatever happens next.
   */
  async receive(req: IncomingMessage, cap: number): Promise<Spooled | { refused: SpoolRefusal }> {
    this.sweep();
    const declared = Number(req.headers["content-length"] ?? Number.NaN);
    if (Number.isFinite(declared) && declared > cap) return { refused: "upload-too-large" };
    const reserve = Number.isFinite(declared) ? declared : cap;
    if (this.reserved + reserve > this.budget) {
      this.log(`uploads: ${this.reserved} of ${this.budget} bytes already reserved; a ${reserve}-byte upload waits for another try`);
      return { refused: "uploads-busy" };
    }
    this.reserved += reserve;
    const path = join(this.dir, `${randomBytes(12).toString("hex")}.part`);
    this.live.add(path);
    let released = false;
    const release = () => { if (released) return; released = true; this.reserved -= reserve; this.live.delete(path); rmSync(path, { force: true }); };
    let size = 0, over = false;
    const heads: Buffer[] = [];
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > Math.min(cap, reserve)) { over = true; done(new Error("over the cap")); return; }
        if (heads.length === 0 || Buffer.concat(heads).length < 16) heads.push(chunk.subarray(0, 16));
        done(null, chunk);
      },
    });
    // The request is piped in, not part of the pipeline: a pipeline destroys every stream it holds on an error, and the
    // request's socket is what the refusal goes back on. A request that ends before its body did is a cancel.
    const sink = pipeline(count, createWriteStream(path, { mode: 0o600 }));
    const cancelled = () => { if (!req.complete) count.destroy(new Error("cancelled")); };
    req.once("close", cancelled); req.once("error", cancelled);
    req.pipe(count);
    try {
      await sink;
    } catch {
      req.unpipe(count);
      release();
      return { refused: over ? "upload-too-large" : "upload-cancelled" };
    } finally {
      req.off("close", cancelled); req.off("error", cancelled);
    }
    return { path, size, head: Buffer.concat(heads).subarray(0, 16), release };
  }
}
