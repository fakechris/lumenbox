import type { AgentProfile, AgentRecord } from "./registry.ts";
import { tr } from "../i18n/messages.ts";

/** How many teams one agent may be in, and how long a team name may be. */
export const MAX_TAGS = 5;
export const MAX_TAG_CHARS = 24;

/**
 * Team names, cleaned up.
 *
 * Lowercased and trimmed so "Editorial" and "editorial " are one team rather than two — the
 * failure that makes grouping useless is two spellings of the same department. Deduplicated,
 * bounded, and anything that is not a word is dropped rather than refused: this is called from a
 * tool an agent uses, and a refusal there costs a turn to learn something the system can fix.
 */
export function normaliseTags(tags: readonly unknown[]): string[] {
  const seen: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9\u4e00-\u9fff-]/g, "");
    if (tag === "" || tag.length > MAX_TAG_CHARS) continue;
    if (!seen.includes(tag)) seen.push(tag);
    if (seen.length >= MAX_TAGS) break;
  }
  return seen;
}

type Reason = "admin-ledger-failed" | "team-source" | "team-target" | "team-unchanged" | "team-missing" | "team-conflict" | "team-rollback";

/** Keep the plain diagnostic for registry callers and a stable reason for localized clients. */
export function renameRefusal(code: Reason, vars: Record<string, string | number>) {
  return { refused: tr("err." + code, "en", vars), code, vars };
}

export type PrepareRename = (edits: readonly { id: string; tags: string[] }[], target: string) => boolean;

/** Validate once, then record the whole plan before touching the first profile. */
export function renameMembers(agents: AgentRecord[], from: string, to: string, write: (id: string, profile: AgentProfile) => void, prepare?: PrepareRename) {
  const [source] = normaliseTags([from]);
  const [target] = normaliseTags([to]);
  if (source === undefined) return renameRefusal("team-source", { name: from });
  if (target === undefined) return renameRefusal("team-target", { name: to, max: MAX_TAG_CHARS });
  if (source === target) return renameRefusal("team-unchanged", { name: source });
  const members = agents.filter(record => (record.profile.tags ?? []).includes(source));
  if (members.length === 0) return renameRefusal("team-missing", { name: source });
  if (agents.some(record => (record.profile.tags ?? []).includes(target))) {
    return renameRefusal("team-conflict", { name: target });
  }
  const edits = members.map(({ id, profile }) => ({ id, profile, tags: profile.tags!.map(tag => tag === source ? target : tag) }));
  if (prepare && !prepare(edits, target)) return renameRefusal("admin-ledger-failed", {});
  const written: { id: string; before: AgentProfile }[] = [];
  try {
    for (const record of edits) {
      const before = { ...record.profile };
      write(record.id, { ...record.profile, tags: record.tags });
      written.push({ id: record.id, before });
    }
  } catch (error) {
    for (const { id, before } of written) write(id, before);
    return renameRefusal("team-rollback", { at: written.length + 1, total: members.length, why: error instanceof Error ? error.message : String(error) });
  }
  return { renamed: members.map(record => record.id) };
}
