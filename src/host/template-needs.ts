/**
 * Which of a template's routines wait for a connector (INV-2371): a routine names the connectors it cannot run
 * without in its frontmatter, with the key every skill uses (`connectors: mcp:crm, mcp:calendar`, read by
 * `skillNeedsFrom`), so an import can say which routines wait and for what, by name.
 *
 * The routine's own text says what to answer when it runs without the connector.
 */

import { parseSkillFile, skillNeedsFrom } from "./skills.ts";
import type { BotTemplate } from "./template.ts";

export function profileOnly(template: BotTemplate): boolean {
  return template.skills.length === 0 && template.memory.length === 0 && template.routines.length === 0;
}

/** The connectors a routine file says it needs. */
export function routineNeeds(text: string): string[] {
  return [...(skillNeedsFrom(parseSkillFile(text).meta)?.connectors ?? [])];
}

/** The routines of a template that wait for a connector this installation does not have: each with what it waits for. */
export function routinesWaiting(template: Pick<BotTemplate, "routines">, missing: readonly string[]): { routine: string; connectors: string[] }[] {
  const absent = new Set(missing);
  return template.routines.flatMap(routine => {
    const connectors = routineNeeds(routine.files["SKILL.md"] ?? "").filter(connector => absent.has(connector));
    return connectors.length > 0 ? [{ routine: routine.name, connectors }] : [];
  });
}

/**
 * What the new agent's first turn is told about connectors that are not here. A connector is told, never asked about:
 * a person connects it in Settings. When a routine waits for one, the agent names the routine and the connector, so
 * nobody finds out from a brief that never came.
 */
export function notConnectedCue(template: Pick<BotTemplate, "routines">, missing: readonly string[]): string {
  if (missing.length === 0) return "";
  const waiting = routinesWaiting(template, missing);
  const told = `Not connected here, and not yours to ask about: ${missing.join(", ")}`;
  if (waiting.length === 0) return `${told} — mention it in one clause only if a routine depends on it. `;
  const list = waiting.map(entry => `"${entry.routine}" (needs ${entry.connectors.join(", ")})`).join("; ");
  return `${told}. Tell the person plainly, by name: these routines do not run until it is connected in Settings → Connectors: ${list}. `;
}
