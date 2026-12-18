/**
 * A dispatched computer tool can report a real outage. A name absent from the offer
 * only describes this turn's scope. A person can still use another authorized tool.
 * Repeated all-refusal rounds return control (INV-3185). In eval runs nobody can
 * restore the resource, so we cache the refusal and tell the model to route around it.
 */

/** Host-UI confirmation/handoff tools withheld in unattended eval runs (AGENTBOX_EVAL=1). */
export const EVAL_WITHHELD_TOOLS: ReadonlySet<string> = new Set([
  "AskUser",
  "AskSecret",
  "ShowUI",
  "Outbox",
  "HandOverDesktop",
  "WaitForControl",
]);

export class MissingTools {
  private readonly why = new Map<string, string>();

  /** `routeAround` is the eval run's setting: true lets the turn go on without the tool. */
  constructor(readonly routeAround: boolean) {}

  /** Whether this tool is already known missing in an eval run: the call gets the answer without being tried again. */
  known(tool: string): boolean {
    return this.routeAround && this.why.has(tool);
  }

  /** Note the tool as missing. True when the turn goes on (an eval run); false when it stops for a person. */
  note(tool: string, why: string): boolean {
    if (!this.routeAround) return false;
    if (!this.why.has(tool)) this.why.set(tool, why.trim().split("\n")[0]!.slice(0, 200));
    return true;
  }

  /** Note it and return what the model is told, or undefined when the turn stops for a person. */
  route(tool: string, why: string): string | undefined {
    return this.note(tool, why) ? this.answer(tool) : undefined;
  }

  /** What the model is told about a missing tool in an eval run. */
  answer(tool: string): string {
    return `${tool} is unavailable in this run (${this.why.get(tool) ?? "not offered here"}), and nobody can restore it before the run ends. ` +
      `Do the rest another way if there is one — WebFetch and WebSearch read the web without a desktop; bash and the file tools work on files — and deliver what was asked. ` +
      `If it cannot be done without ${tool}, say so in your reply and stop; do not say it was done.`;
  }
}
