/** The host remembers entry into managed delivery even before a first grant exists.
 * A disappearing file or a different runner cannot opt the box's routine back out. */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { appendLineDurably, readRecords, type LedgerKind } from "./jsonl.ts";

export const LEDGER_KIND: LedgerKind = "record";
type Change = { key: string; id: string; previous?: string; release?: { owner: string; agent: string; hash: string } };

export class RoutineRouteBindings {
  private readonly latest = new Map<string, Change>();
  private readonly epochs = new Map<string, string>();
  private uncertain = false;
  constructor(private readonly path?: string) {
    try {
      if (!path) return;
      const rows = readRecords<Change>(path, () => { throw new Error("Invalid routine binding record"); });
      for (const row of rows) {
        if (!row?.id || !row.key || row.previous !== this.latest.get(row.key)?.id ||
            (row.release !== undefined && (!row.release?.owner || !row.release.agent || !row.release.hash || !row.previous)))
          throw new Error("Invalid routine binding");
        this.apply(row);
      }
      this.recoverBind(path);
    } catch {
      this.uncertain = true;
      console.error("[routines] Cannot verify outbound history. Restore the route bindings before enabling network access.");
    }
  }

  get unavailable() { return this.uncertain; }

  // A first append can fail without leaving even a torn line. Replay only a
  // pending restriction, never an owner release. A partial marker is a fault.
  private recoverBind(path: string) {
    const marker = path + ".pending";
    let text: string;
    try { text = readFileSync(marker, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const row = JSON.parse(text) as Change;
    if (!row?.id || !row.key || row.release !== undefined) throw new Error("Invalid pending binding");
    const last = this.latest.get(row.key);
    if (last?.id !== row.id) {
      if (row.previous !== last?.id) throw new Error("Conflicting pending binding");
      appendLineDurably(path, JSON.stringify(row));
      this.apply(row);
    } else if (last.release) throw new Error("Conflicting release");
    unlinkSync(marker);
  }

  private apply(row: Change) {
    this.latest.set(row.key, row);
    if (row.release) this.epochs.set(row.key, row.id);
  }

  private record(key: string, release?: Change["release"]) {
    const row = { key, id: randomUUID(), previous: this.latest.get(key)?.id, release };
    try {
      if (this.path) {
        mkdirSync(dirname(this.path), { recursive: true });
        const marker = this.path + ".pending", record = JSON.stringify(row);
        if (!release) writeFileSync(marker, record, { flag: "wx", mode: 0o600, flush: true });
        appendLineDurably(this.path, record);
        if (!release) unlinkSync(marker);
      }
      this.apply(row);
      return true;
    } catch {
      this.uncertain = true;
      console.error("[routines] Cannot persist outbound permissions. Check the host's routine ledger.");
      return false;
    }
  }

  active(key: string) {
    const last = this.latest.get(key);
    return this.uncertain || last?.release ? undefined : last?.id;
  }

  required(key: string, declared?: boolean) {
    if (this.uncertain || this.active(key)) return true;
    if (!declared) return false;
    this.record(key);
    return true;
  }

  release(key: string, expected: string, owner: string, agent: string, hash: string) {
    return !!expected && !!owner && !!agent && !!hash && this.active(key) === expected &&
      this.record(key, { owner, agent, hash });
  }

  /** Retire grants of every runner on release, even if the exact old files reappear. */
  epoch(key: string) {
    if (this.uncertain) throw new Error("Routine outbound history unavailable");
    return this.epochs.get(key);
  }
}
