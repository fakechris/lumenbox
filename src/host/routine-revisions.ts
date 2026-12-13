/** Approved supplements to a process's instructions. Never install a model-generated skill or script. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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
  constructor(private readonly path?: string) {
    if (path && existsSync(path)) {
      for (const raw of readFileSync(path, "utf8").split("\n")) {
        if (!raw.trim()) continue;
        const row: Decision = JSON.parse(raw);
        if (!row.id || typeof row.text !== "string" || row.parent !== this.head(row)) throw new Error("Invalid routine revision history");
        this.log.push(row);
      }
    }
  }

  history(scope: RevisionKey) {
    return this.log.filter(r => r.key === scope.key && r.agent === scope.agent && r.base === scope.base);
  }

  head(scope: RevisionKey) { return this.history(scope).at(-1)?.id ?? scope.base; }

  /** Every transition, including a rollback, has a fresh identity. A past send grant cannot reactivate. */
  change(scope: RevisionKey, expected: string, by: string, proposal: { text: string; evidence: string; samples: string[] } | { restore: string }) {
    if (!by || expected !== this.head(scope)) return undefined;
    const restore = "restore" in proposal ? proposal.restore : undefined;
    const prior = this.history(scope).find(r => r.id === restore);
    if ("restore" in proposal && (!restore || restore === expected || (restore !== scope.base && !prior))) return undefined;
    const row: Decision = {
      ...scope, id: randomUUID(), parent: expected, by, at: new Date().toISOString(),
      ...("text" in proposal ? proposal : { restored: proposal.restore, text: prior?.text ?? "", evidence: prior?.evidence ?? "", samples: prior?.samples ?? [] }),
    };
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true });
      appendLineDurably(this.path, JSON.stringify(row));
    }
    this.log.push(row);
    return row;
  }

  /** Salt the full file fingerprint on all outbound paths, including approvals and queued deliveries. */
  grantHash(key: string, agent: string, hash: string) {
    const last = this.log.findLast(r => r.key === key && r.agent === agent);
    return hash && last ? digest(JSON.stringify([hash, last.id])) : hash;
  }
}
