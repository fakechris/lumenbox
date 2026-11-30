/**
 * Keeping the policy record bounded (split from policy.ts for size): past `COMPACT_AT` lines the
 * live file is rewritten with the standing grants re-stated ahead of its last `KEEP_ON_COMPACT`
 * lines, and what leaves it goes to the monthly archive first — moved, never lost.
 */

import { renameSync, writeFileSync } from "node:fs";
import { envNumber } from "../config.ts";
import { archiveSettled } from "./jsonl.ts";
import type { PolicyEvent, StandingGrant } from "./policy.ts";

export const COMPACT_AT = envNumber("AGENTBOX_POLICY_COMPACT_AT", 20_000);
const KEEP_ON_COMPACT = envNumber("AGENTBOX_POLICY_KEEP", 5_000);

/** A standing grant written back by compaction rather than by a person. */
function isRestatement(line: string): boolean {
  try {
    const event = JSON.parse(line) as { kind?: unknown; by?: unknown };
    return event.kind === "approval-granted-always" && event.by === "compaction";
  } catch {
    return false;
  }
}

/** Rewrites the log with what still matters, so it does not grow without bound. */
export function compactPolicyLog(path: string, lines: readonly string[], grants: readonly StandingGrant[], log: (line: string) => void): void {
  try {
    // Standing grants are re-stated ahead of the tail: a grant given months ago is
    // still in force, and a compaction that keeps only recent events must not
    // silently turn "always" back into "ask me every time". A rule about this computer
    // (INV-2394) is re-stated with its rule.
    const standing = grants.map(grant =>
      JSON.stringify({
        at: grant.grantedAt,
        kind: "approval-granted-always",
        id: grant.id,
        by: "compaction",
        fingerprint: grant.fingerprint,
        description: grant.description,
        agentId: grant.agentId,
        ...(grant.rule !== undefined ? { rule: grant.rule } : {}),
      } satisfies PolicyEvent)
    );
    const kept = [...standing, ...lines.slice(-KEEP_ON_COMPACT)];
    // What leaves the live file goes to the archive first: moved, never lost. Except the
    // grants an earlier compaction re-stated: each is a copy of a line already archived or
    // still live, and archiving it would put the same grant in the record once per compaction.
    archiveSettled(path, lines.slice(0, Math.max(0, lines.length - KEEP_ON_COMPACT)).filter(line => !isRestatement(line)));
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${kept.join("\n")}\n`, "utf8");
    renameSync(temp, path);
    log(`policy: compacted the log to its last ${kept.length} events`);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    log(`policy: cannot compact ${path} (${detail})`);
  }
}
