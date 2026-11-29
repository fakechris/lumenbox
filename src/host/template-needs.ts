/**
 * What a template's routines need connected (INV-2371): a routine names the connectors it cannot run without in its
 * frontmatter (`needs: mcp:crm, mcp:calendar`), so an import can say which routines wait and for what, by name.
 *
 * The line is read here and nowhere else: the routine loader ignores a key it does not know, so `needs:` changes
 * nothing about when a routine fires. The routine's own text says what to answer when it runs without the connector.
 */

import type { BotTemplate } from "./template.ts";

/** The connectors a routine file says it needs. */
export function routineNeeds(text: string): string[] {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
  const line = /^needs:\s*(.+)$/m.exec(head)?.[1] ?? "";
  return line.split(",").map(part => part.trim().replace(/^["']|["']$/g, "")).filter(part => part !== "");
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
