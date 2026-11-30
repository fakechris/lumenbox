/**
 * The box a route makes a new agent in (INV-2420): the rule of agent-target.ts, with the refusals a route
 * answers — a malformed id, no such box, not the caller's, or not running.
 */

import { agentTarget } from "./agent-target.ts";
import { apiError, type ApiError } from "./api-error.ts";

const { defaultTargetOf, targetRefusalOf } = agentTarget;

export interface TargetDeps {
  /** The installation's own box. */
  own: string;
  /** Every registered box. */
  entries: readonly { id: string; name: string }[];
  mayRead(id: string): boolean;
  connected(id: string): boolean;
  /** The caller's own sandboxes (first-screen-route.ts `yoursOf`). */
  yours: ReadonlySet<string>;
}

/** The box a route makes an agent in, or the refusal it answers with: a malformed id, no such box, not the caller's, or not running. */
export function agentTargetOf(requested: unknown, deps: TargetDeps): { id: string } | { status: number; body: ApiError } {
  if (requested !== undefined && typeof requested !== "string") return { status: 400, body: apiError("box-id-invalid") };
  const rows = deps.entries.filter(entry => deps.mayRead(entry.id)).map(entry => ({ id: entry.id, name: entry.name, connected: deps.connected(entry.id), yours: deps.yours.has(entry.id) }));
  const named = typeof requested === "string" ? requested.trim() : "";
  const id = named === "" ? defaultTargetOf(rows, deps.own) : named;
  if (id === "") return { status: 403, body: apiError("box-not-yours") };
  if (!deps.entries.some(entry => entry.id === id)) return { status: 404, body: apiError("box-unknown") };
  const row = rows.find(box => box.id === id);
  if (row === undefined) return { status: 403, body: apiError("box-not-yours") };
  if (targetRefusalOf(row, deps.own) !== "") return { status: 409, body: apiError("box-cannot-take-agent", { box: row.name }) };
  return { id };
}
