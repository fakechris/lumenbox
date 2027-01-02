/** Presentation for a target already admitted by its owner. Never an authorization
 * or evidence of delivery. Only the host policy may supply urgency. */
export const strength = {
  silent: 0, work: 1, digest: 2, ordinary: 3, decision: 4, urgent: 5,
} as const;

export function presentation(facts: {
  route: "record" | "information" | "digest" | "notice" | "decision";
  urgent?: boolean;
  seen?: boolean;
  owed?: boolean;
  exhausted?: boolean;
}) {
  const decision = facts.route === "decision";
  const urgent = facts.route !== "record" && facts.urgent === true;
  const level = facts.route === "record" ? strength.silent
    : urgent ? strength.urgent
    : decision ? strength.decision
    : facts.route === "information" ? strength.work
    : facts.route === "digest" || (facts.exhausted && !facts.owed) ? strength.digest : strength.ordinary;
  return { level, decision, urgent, seen: facts.seen, waitsForQuiet: level === strength.ordinary && !facts.owed };
}
