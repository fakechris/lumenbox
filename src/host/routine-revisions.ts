/** Approved supplements to a process's instructions. Never install a model-generated skill or script. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { appendLineDurably, type LedgerKind } from "./jsonl.ts";

export const LEDGER_KIND: LedgerKind = "record";

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export type RevisionKey = { key: string; agent: string; base: string };
type Decision = RevisionKey & {
  id: string; parent: string; by: string; at: string; text: string;
  restored?: string; evidence: string; samples: string[];
};

export function supplement(text: string) {
  return text ? "\n\n[host] Owner-approved guidance for this routine. All existing tool restrictions and approvals still apply.\n" + text : "";
}

export class RoutineRevisions {
  private readonly log: Decision[] = [];
  private uncertain = false;
  get unavailable(): boolean { return this.uncertain; }
  constructor(private readonly path?: string) {
    try { this.reload(); }
    catch {
      // A missing row could have revoked a grant. Keep the file intact and never activate a partial history.
      this.log.length = 0;
      this.uncertain = true;
      console.error("[routines] Cannot verify guidance history. Restore the revisions file before using guidance or send grants.", path);
    }
  }

  private reload() {
    const path = this.path;
    this.log.length = 0;
    if (path && existsSync(path)) {
      const file = readFileSync(path);
      const rows = file.toString("utf8").split("\n");
      for (const [index, raw] of rows.entries()) {
        if (!raw.trim()) continue;
        let row: Decision;
        try { row = JSON.parse(raw); } catch (error) {
          if (index !== rows.length - 1) throw error;
          // Only an unterminated, unparseable tail can be a partial append. Preserve its bytes.
          const offset = file.lastIndexOf(10) + 1;
          writeFileSync(path + ".partial-" + randomUUID(), file.subarray(offset), { mode: 0o600, flag: "wx" });
          truncateSync(path, offset);
          break;
        }
        if (!row.id || typeof row.text !== "string" || row.parent !== this.head(row)) throw new Error("Invalid routine revision history");
        this.log.push(row);
      }
    }
  }

  hasChanges(key: string, agent: string) {
    return this.uncertain || this.log.some(r => r.key === key && r.agent === agent);
  }

  history(scope: RevisionKey) {
    return this.log.filter(r => r.key === scope.key && r.agent === scope.agent && r.base === scope.base);
  }

  head(scope: RevisionKey) { return this.history(scope).at(-1)?.id ?? scope.base; }

  /** Audit parents never change. Undo traverses the content that was restored, not the undo event. */
  previous(scope: RevisionKey) {
    const history = this.history(scope);
    const byId = new Map(history.map(row => [row.id, row]));
    let active = history.at(-1);
    const seen = new Set<string>();
    while (active?.restored) {
      if (seen.has(active.id)) return;
      seen.add(active.id);
      active = byId.get(active.restored);
    }
    return active?.parent;
  }

  inactive(scope: RevisionKey) {
    const last = this.log.findLast(r => r.key === scope.key && r.agent === scope.agent);
    return !!last?.text && last.base !== scope.base && !this.history(scope).length;
  }

  /** Every transition, including a rollback, has a fresh identity. A past send grant cannot reactivate. */
  change(scope: RevisionKey, expected: string, by: string, proposal: { text: string; evidence: string; samples: string[] } | { restore: string }) {
    if (this.uncertain || !by || expected !== this.head(scope)) return undefined;
    const restore = "restore" in proposal ? proposal.restore : undefined;
    const prior = this.history(scope).find(r => r.id === restore);
    if ("restore" in proposal && (!restore || restore === expected || (restore !== scope.base && !prior))) return undefined;
    const row: Decision = {
      ...scope, id: randomUUID(), parent: expected, by, at: new Date().toISOString(),
      ...("text" in proposal ? proposal : { restored: proposal.restore, text: prior?.text ?? "", evidence: prior?.evidence ?? "", samples: prior?.samples ?? [] }),
    };
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true });
      try { appendLineDurably(this.path, JSON.stringify(row)); }
      catch (error) {
        this.uncertain = true;
        try { this.reload(); } catch { this.log.length = 0; throw error; }
        this.uncertain = false;
        throw error;
      }
    }
    this.log.push(row);
    return row;
  }

  /** Salt the full file fingerprint on all outbound paths, including approvals and queued deliveries. */
  grantHash(key: string, agent: string, hash: string) {
    if (this.uncertain) throw new Error("Routine revision history unavailable");
    const last = this.log.findLast(r => r.key === key && r.agent === agent);
    return hash && last ? digest(JSON.stringify([hash, last.id])) : hash;
  }
}
