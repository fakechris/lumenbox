import { checkDeliverable, isBroken } from "../host/deliverables.ts";

/**
 * Why a file must not go out, as "name — reason", or undefined when it may.
 *
 * Only what cannot be opened is held. A placeholder or a ragged CSV is the agent's to judge
 * and was put to it before the turn ended; holding those here would stop a template somebody
 * asked for.
 */
export function heldBack(file: { name: string; base64: string }): string | undefined {
  const problems = checkDeliverable(file.name, Buffer.from(file.base64, "base64"));
  if (!isBroken(problems)) return undefined;
  const reasons = problems.filter(problem => problem.severity === "broken").map(problem => problem.detail);
  return `${file.name} — ${reasons.join("; ")}`;
}
