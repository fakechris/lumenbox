import { streamName } from "./org-db.ts";
import { control, controlLines } from "./org-control.ts";
import { orgStream } from "./org-db.ts";
/**
 * The pieces an audit package is made of and read back with (INV-2314, docs/111 §7): a ledger's lines read one at
 * a time, the chain that links each exported line to the one before it, and a `.tar.gz` written and read as a
 * stream, so neither the export nor the check ever holds a whole organisation's records in memory.
 *
 * The tar is plain POSIX ustar, which `tar xzf` opens anywhere; only regular files are written or read.
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { archivePaths } from "./jsonl.ts";

/** Where every entry of a package lives inside the tar, so unpacking it makes one directory. */
export const PACKAGE_ROOT = "audit";

/**
 * The files a ledger is read from, oldest first: a `record` ledger's monthly archives (jsonl.ts), a rotated
 * generation (`.1`, egress/events.ts), then the live file. One stream, as it stands when it is read.
 */
export function ledgerSources(path: string): string[] {
  if (orgStream(path)) return [path];
  return [...archivePaths(path), ...(existsSync(`${path}.1`) ? [`${path}.1`] : []), path].filter(existsSync);
}

/** Every non-blank line of the sources in order, read as a stream. A blank line is no line: positions skip it. */
export async function* streamLines(paths: readonly string[]): AsyncGenerator<string> {
  for (const path of paths) {
    const db = orgStream(path);
    if (db) {
      const name = streamName(path);
      if (control(name)) yield* controlLines(db,name,true);
      yield* db.iterate(name);
      continue;
    }
    const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of lines) if (line.trim() !== "") yield line;
  }
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * One step of the chain: what a line is worth given everything before it in the export. The chain starts from the
 * digest of the ledger's line just before the export's first (`before`), or from "" when the export starts at the
 * ledger's first line, so a later export that begins where an earlier one ended names the earlier's last line.
 */
export const chainStep = (previous: string, line: string): string => sha256(`${previous}\n${line}`);

const BLOCK = 512;

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

/** One ustar header for a regular file. Names stay under 100 bytes here, so the prefix field is never needed. */
export function tarHeader(name: string, size: number, mtime: Date): Buffer {
  const header = Buffer.alloc(BLOCK, 0);
  if (Buffer.byteLength(name) > 99) throw new Error(`a package entry's name is too long: ${name}`);
  header.write(name, 0, "utf8");
  header.write(octal(0o600, 8), 100, "ascii");
  header.write(octal(0, 8), 108, "ascii");
  header.write(octal(0, 8), 116, "ascii");
  header.write(octal(size, 12), 124, "ascii");
  header.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write("0", 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

/** The zeros after an entry's body, to the next block. */
export const tarPadding = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK, 0);
/** Two zero blocks: the end of the archive. */
export const tarEnd = (): Buffer => Buffer.alloc(BLOCK * 2, 0);

/** Writes to a stream and waits when it asks to: the export never runs ahead of a slow download. */
export async function writeAll(sink: Writable, chunk: Buffer | string): Promise<void> {
  if (sink.destroyed) throw new Error("the package's reader went away");
  if (sink.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const done = (error?: Error) => { sink.off("drain", done); sink.off("error", done); sink.off("close", closed); if (error) reject(error); else resolve(); };
    const closed = () => done(new Error("the package's reader went away"));
    sink.once("drain", done); sink.once("error", done); sink.once("close", closed);
  });
}

export interface TarEntryReader {
  data(chunk: Buffer): void;
  end(): void;
}

/**
 * Reads a tar stream one entry at a time, handing each entry's body over in pieces as it arrives. `open` is told an
 * entry's name and size and returns what reads it; an entry it returns nothing for is skipped.
 */
export async function readTar(input: Readable, open: (name: string, size: number) => TarEntryReader | undefined): Promise<void> {
  let buffered = Buffer.alloc(0);
  let entry: { reader: TarEntryReader | undefined; left: number; pad: number } | undefined;
  let ended = false;
  for await (const piece of input) {
    buffered = Buffer.concat([buffered, piece as Buffer]);
    while (!ended) {
      if (entry !== undefined) {
        if (entry.left > 0) {
          if (buffered.length === 0) break;
          const take = Math.min(entry.left, buffered.length);
          entry.reader?.data(buffered.subarray(0, take));
          buffered = buffered.subarray(take);
          entry.left -= take;
          if (entry.left > 0) break;
          entry.reader?.end();
        }
        if (buffered.length < entry.pad) break;
        buffered = buffered.subarray(entry.pad);
        entry = undefined;
        continue;
      }
      if (buffered.length < BLOCK) break;
      const header = buffered.subarray(0, BLOCK);
      buffered = buffered.subarray(BLOCK);
      if (header.every(byte => byte === 0)) { ended = true; break; }
      const field = (at: number, width: number) => header.subarray(at, at + width).toString("utf8").replace(/\0.*$/s, "").trim();
      const prefix = field(345, 155);
      const name = prefix === "" ? field(0, 100) : `${prefix}/${field(0, 100)}`;
      const size = Number.parseInt(field(124, 12) || "0", 8);
      const type = field(156, 1);
      const reader = type === "0" || type === "" ? open(name, size) : undefined;
      entry = { reader, left: size, pad: (BLOCK - (size % BLOCK)) % BLOCK };
      if (size === 0) { reader?.end(); entry.left = 0; }
    }
  }
  if (entry !== undefined && entry.left > 0) throw new Error("the package ends in the middle of a file");
}

/** Splits a byte stream into lines, as the export wrote them: each ends in "\n". */
export class LineSplitter {
  private rest = Buffer.alloc(0);
  constructor(private readonly onLine: (line: string) => void) {}
  data(chunk: Buffer): void {
    let buffer = this.rest.length > 0 ? Buffer.concat([this.rest, chunk]) : chunk;
    for (let at = buffer.indexOf(0x0a); at >= 0; at = buffer.indexOf(0x0a)) {
      this.onLine(buffer.subarray(0, at).toString("utf8"));
      buffer = buffer.subarray(at + 1);
    }
    this.rest = Buffer.from(buffer);
  }
  /** What was left without a newline: a file the export did not write that way. */
  end(): string { return this.rest.toString("utf8"); }
}
