/**
 * The single calls a record no longer holds in its working file, kept for a time and up to a size (INV-3589, docs/136).
 *
 * A record adds its old rows up before it lets them go (usage-history.ts, call-history.ts). Those sums stay for good. The
 * rows themselves come here, one piece per batch, so the last weeks can still be read call by call. A piece is only ever
 * a second copy of what a sum already counts: removing one loses detail, never a number, and nothing here is added up.
 *
 * Both limits are read when they are used: config.json is applied after this module loads (INV-3404).
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { envNumber } from "../config.ts";
import type { LedgerKind } from "./jsonl.ts";

export const LEDGER_KIND: LedgerKind = "feed";
const DAY_MS = 86_400_000;

/** How long single calls are kept, and how much room all of them may take. Either at zero keeps none. */
export const detailDays = (): number => Math.max(0, envNumber("AGENTBOX_DETAIL_DAYS", 30));
export const detailBytes = (): number => Math.max(0, envNumber("AGENTBOX_DETAIL_MAX_MB", 200)) * 1024 * 1024;

export interface Piece {
  /** What the record calls it: the batch it stands for. */
  tag: string;
  path: string;
  /** When its newest row was written. */
  to: number;
  size: number;
}

const NAME = /^(\d+)-(.+)\.jsonl$/;

export class DetailArchive {
  /** `share`: the part of the installation's room this record may take. The records split it, so the total holds. */
  constructor(private readonly dir: string, private readonly share = 0.5, private readonly now: () => number = Date.now) {}

  private all(): Piece[] {
    let names: string[] = [];
    try { names = readdirSync(this.dir); } catch { return []; }
    return names.flatMap(name => {
      const match = NAME.exec(name), path = join(this.dir, name);
      if (!match) return [];
      try { return [{ tag: match[2]!, path, to: Number(match[1]), size: statSync(path).size }]; } catch { return []; }
    }).sort((a, b) => a.to - b.to || (a.tag < b.tag ? -1 : 1));
  }

  /** The pieces still inside the time kept, oldest first. One past it is not read, whether or not it was removed yet. */
  pieces(): Piece[] {
    const horizon = this.now() - detailDays() * DAY_MS;
    return this.all().filter(piece => piece.to >= horizon);
  }

  private target(to: number, tag: string): string {
    mkdirSync(this.dir, { recursive: true });
    return join(this.dir, `${Math.max(0, Math.floor(to))}-${tag}.jsonl`);
  }

  /** Keeps `text` as a piece. Throws when it could not be written, and then the caller must not drop its rows. */
  put(to: number, tag: string, text: string): void {
    const path = this.target(to, tag), temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, text, "utf8");
    renameSync(temp, path);
  }

  /**
   * Takes a file the record is done writing as a piece. Throws when it could not be moved. `keys` is kept beside it for
   * `keysOf`; a list that could not be written is no loss, its reader works it out from the piece.
   */
  adopt(to: number, tag: string, from: string, keys: readonly string[]): void {
    const path = this.target(to, tag);
    renameSync(from, path);
    try { writeFileSync(`${path}.keys`, JSON.stringify(keys), "utf8"); } catch { /* worked out again when read */ }
  }

  /** The list kept beside a piece, or undefined when there is none that can be read. */
  keysOf(piece: string): string[] | undefined {
    try { const keys = JSON.parse(readFileSync(`${piece}.keys`, "utf8")) as unknown; return Array.isArray(keys) ? keys.map(String) : undefined; } catch { return undefined; }
  }

  /** Removes a piece and whatever was kept beside it under the same name. */
  private remove(piece: Piece): void {
    for (const path of [piece.path, `${piece.path}.keys`]) try { rmSync(path, { force: true }); } catch { /* tried again at the next batch */ }
  }

  drop(tag: (tag: string) => boolean): void {
    for (const piece of this.all()) if (tag(piece.tag)) this.remove(piece);
  }

  /** Past the time kept a piece goes; past the room, the oldest go until the rest fits. */
  prune(): void {
    const horizon = this.now() - detailDays() * DAY_MS, room = detailBytes() * this.share;
    const kept = this.all().filter(piece => { if (piece.to >= horizon) return true; this.remove(piece); return false; });
    let size = kept.reduce((all, piece) => all + piece.size, 0);
    for (const piece of kept) { if (size <= room) break; this.remove(piece); size -= piece.size; }
  }
}
