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

type Reason = "team-source" | "team-target" | "team-unchanged" | "team-missing" | "team-conflict" | "team-rollback";

/** Keep the plain diagnostic for registry callers and a stable reason for localized clients. */
export function renameRefusal(code: Reason, vars: Record<string, string | number>) {
  return { refused: tr("err." + code, "en", vars), code, vars };
}
