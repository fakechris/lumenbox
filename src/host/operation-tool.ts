/**
 * RunOperation (INV-1378): an agent runs a published operation — the skill's operation.json — on
 * its own desktop's browser, with no model in the loop. A write operation asks a person once for
 * the whole declared path first. A failure comes back typed, with the step, so the agent can do
 * the task live instead and say the operation needs re-teaching.
 */
import { commitsOf, type Operation, operationProblem, runOperation } from "./operation.ts";
import { desktopGuardOn, isDesktopWrite } from "./computer-vision.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import { desktopRunner } from "./operation-desktop.ts";
import { skillsDir } from "./box-paths.ts";
import type { ToolContext } from "./tools.ts";

export function withOperationTool(tools: { name: string; input_schema: unknown }[]): void {
  if (!tools.some(tool => tool.name === "browser_act")) return;
  tools.push({
    name: "RunOperation",
    description:
      "Run a taught operation: a skill whose folder holds operation.json replays its browser (and desktop) steps with no model, " +
      "and returns its output as JSON. Use it when such a skill fits the request — it is faster and more exact than doing the steps yourself. " +
      "If it fails, it says at which step and why; then do the task live and tell the person the operation may need re-teaching.",
    input_schema: {
      type: "object",
      properties: {
        skill: { type: "string", description: "The skill's directory name, as in its path under skills/." },
        input: { type: "object", description: "The operation's inputs, by name." },
      },
      required: ["skill", "input"],
    },
  } as never);
}

interface Prepared { finding?: string; run?: () => Promise<ToolOutcome> }

/** Prepare one gate for the complete batch. Execute exactly the definition that was checked. */
export async function prepareDesktop(name: string, context: ToolContext, input: Record<string, unknown>, boxId?: string): Promise<Prepared | ToolOutcome> {
  const display = context.displayIndex ?? 1;
  const target = JSON.stringify([boxId, display, context.conversation ?? "main", context.routineRunId]);
  if (name === "computer") {
    const batch = input.actions;
    return desktopGuardOn() && Array.isArray(batch) && batch.some(isDesktopWrite)
      ? { finding: `Desktop input on ${target}: ${batch.map(a => a.action).join(" → ")}` } : {};
  }
  if (name !== "RunOperation") return {};
  const box = context.box;
  if (box === undefined || context.displayIndex === undefined) return { text: "Outcome: refused — there is no desktop to run the operation on.", isError: true };
  const slug = String(input.skill ?? "");
  if (slug === "." || slug === ".." || !/^[A-Za-z0-9._-]{1,120}$/.test(slug)) return { text: "Outcome: refused — skill is the skill's directory name.", isError: true };
  let op: Operation;
  try {
    op = JSON.parse((await box.readFile(`${skillsDir({ kind: context.boxKind, workDir: context.boxWorkDir })}/${slug}/operation.json`)).content) as Operation;
  } catch (error) {
    return { text: `Outcome: failed — ${slug} has no readable operation.json (${error instanceof Error ? error.message : String(error)}).`, isError: true };
  }
  const problem = operationProblem(op);
  if (problem !== undefined) return { text: `Outcome: failed — ${slug}'s operation is invalid: ${problem}.`, isError: true };
  const values = (input.input !== null && typeof input.input === "object" ? input.input : {}) as Record<string, unknown>;
  const guarded = desktopGuardOn() && op.steps.some(step => "desktop" in step && ("click" in step.desktop || "key" in step.desktop || "type" in step.desktop));
  const asks = commitsOf(op).length > 0 || guarded;
  return {
    ...(asks ? { finding: `Operation on ${target}: ${JSON.stringify(op)}` } : {}),
    run: async () => {
      const where = { display: context.displayIndex, ...(context.boxOwner !== undefined ? { owner: context.boxOwner } : {}) };
      const result = await runOperation(op, values, request => box.browser({ ...request, ...where }), asks, desktopRunner(box, where, undefined, undefined, guarded));
      if (result.ok) return { text: `Outcome: ok. "${op.name}" returned:\n${JSON.stringify(result.output, null, 2)}` };
      return {
        text: `Outcome: failed — "${op.name}" ${result.code}${result.step !== undefined ? ` at step ${result.step}` : ""}: ${result.detail}. The page may have changed since it was taught: do the task live, and tell the person this operation may need re-teaching.`,
        isError: true,
      };
    },
  };
}
