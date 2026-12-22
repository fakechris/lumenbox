/**
 * The run-later tier at dispatch, and its words (INV-1861).
 *
 * The table and the recognition are run-later-paths.ts, which is pure; the card's words are
 * run-later-words.ts. This file is the part that needs a tool's context: the one request dispatch
 * puts to the policy gate for a tool call, and the second question a file tool asks once it has
 * read what a package.json held.
 */

import { PRIVATE_WORKSPACE } from "./box-authority.ts";
import type { BoxClient } from "../box/client.ts";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { currentTaskOf, handsBack, keepsOwnWork } from "./autonomy-level.ts";
import { hasFileTarget } from "./rules.ts";
import { resolveChildToolPath } from "./worktree-isolation.ts";
import { memoryDir, orgSkillsDir, skillsDir, standingRoot, templatesDir, workDir } from "./box-paths.ts";
import { splitWhy } from "./consent-case.ts";
import type { PolicyRequest } from "./policy.ts";
import { packageRunChanges, runLaterPath } from "./run-later-paths.ts";
import { awaitForkConsent } from "./fork-consent.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import { isForkConversation, type ToolContext } from "./tools.ts";
import { askedInRoutine } from "./policy-describe.ts";

/**
 * What dispatch asks the gate about a tool call: who is calling, for whom, on which task and
 * machine. One function, so the second question below is asked as the same caller as the first.
 */
export function toolGateRequest(name: string, input: Record<string, unknown>, context: ToolContext): Extract<PolicyRequest, { kind: "tool" }> {
  const gateway = name === "UseMcpTool" ? input : undefined;
  // A service may itself accept "why" or "command". Its complete payload is the approved action.
  const external = gateway !== undefined || context.mcp?.owns(name) === true;
  if (gateway) name = String(gateway.tool);
  const { input: asked, why } = external
    ? { input: gateway ? (gateway.arguments ?? {}) as Record<string, unknown> : input, why: gateway ? splitWhy(gateway).why : undefined }
    : splitWhy(input); // the agent's case rides beside the action, never inside it (INV-1651)
  // The level of the task this turn is doing (INV-1650). A call that hands the result back carries none: a plan-level task must be able to hand its plan in.
  const task = currentTaskOf(context);
  const box = { kind: context.boxKind, workDir: context.boxWorkDir };
  // Nor does a note or a report kept in the work folder, away from the agent's own skills, routines and memory (INV-2407).
  const own = { work: workDir(box), apart: [skillsDir(box), orgSkillsDir(box), memoryDir(box), standingRoot(box), templatesDir(box)], runsLater: (path: string) => runLaterPath(path) !== undefined };
  const report = !external && keepsOwnWork(name, asked, own, task?.id);
  const handing = !external && handsBack(name, asked, task?.id);
  const level = handing || report ? undefined : task?.level;
  const inFork = isForkConversation(context.conversation);
  const fork = inFork && context.conversation !== undefined
    ? context.pendingWork?.forks?.byChildConversation(context.agent.id, context.conversation)
    : undefined;
  const forkLabel = fork ? `[子任务: ${fork.title ?? fork.brief}]` : inFork ? "[子任务]" : undefined;
  const annotatedWhy = forkLabel !== undefined ? (why !== undefined ? `${forkLabel} ${why}` : forkLabel) : why;
  const returnConversation = inFork ? (fork?.parent ?? MAIN_CONVERSATION) : (context.conversation ?? MAIN_CONVERSATION);
  return {
    kind: "tool",
    ...(context.work ? { returnTo: { work: context.work, conversation: returnConversation } } : {}), ...askedInRoutine(returnConversation),
    agentId: context.agent.id,
    agentName: context.agent.profile.name,
    tool: name, ...(gateway ? { gateway } : {}),
    ...(external ? { external: true as const } : {}),
    input: !external && hasFileTarget(name) && name !== "browser_upload" && typeof asked.path === "string"
      ? { ...asked, path: resolveChildToolPath(asked.path, context.defaultCwd) } : asked,
    ...(annotatedWhy !== undefined ? { why: annotatedWhy } : {}),
    ...(inFork ? { harnessResumes: true } : {}),
    // Whose turn this is, so a rule a person wrote about their own routine work applies from whichever door they drove it (INV-156).
    ...(context.caller?.userId !== undefined ? { principalId: context.caller.userId } : {}),
    ...(context.callerName !== undefined ? { principalName: context.callerName } : {}),
    ...(report && name !== "DeliverFile" && (task?.level === 1 || task?.level === 2) ? { reportPath: String(asked.path) } : {}),
    ...(level !== undefined ? { taskLevel: level, defaultTaskLevel: task?.levelBy === "rule" } : {}),
    ...(handing ? { handsBack: true as const } : {}), // handing its own task back is not a step a person asked to approve (INV-2820)
    ...(context.boxKind === "host" ? { onHostBox: true as const } : {}), // a write on the person's own machine asks (INV-1700)
    ...(context.turnId !== undefined ? { turnId: context.turnId } : {}),
    ...(context.toolUseId !== undefined ? { callId: context.toolUseId } : {}), // the step the verdict is drawn on (INV-1664)
    // A reviewer measured below the bar may not refuse alone: what it found becomes a person's question (INV-1773).
    ...(context.reviewAsks !== undefined ? { reviewAsks: context.reviewAsks } : {}),
  };
}

/**
 * A file tool about to write a file judged by its contents (a package.json): asks the gate only
 * when what the file would run changes, and returns the refusal when the answer is not yes.
 *
 * Every other run-later file was judged by its path before dispatch reached the tool. This one
 * cannot be: most writes to a package.json change a version or a dependency, and asking about
 * those would teach a person to click through the card that matters. `before` is what the file
 * holds now when the tool has already read it; otherwise it is read here, and a file that is not
 * there or cannot be read is one that ran nothing.
 */
export async function runLaterContentCheck(
  context: ToolContext,
  box: Pick<BoxClient, "readFile">,
  name: string,
  input: Record<string, unknown>,
  path: string,
  after: string,
  before?: string
): Promise<ToolOutcome | undefined> {
  const entry = runLaterPath(path);
  if (context.privateAction === PRIVATE_WORKSPACE || entry?.byContent !== true || context.policy === undefined) return undefined;
  const was = before ?? (await box.readFile(path).then(file => (file.truncated ? undefined : file.content), () => undefined));
  if (packageRunChanges(was, after).length === 0) return undefined;
  const gateReq = { ...toolGateRequest(name, input, context), runLater: { path, by: entry.by } };
  const decision = context.policy.check(gateReq);
  if (decision.allow) return undefined;
  if (isForkConversation(context.conversation) && decision.approval !== undefined) {
    const verdict = await awaitForkConsent(context.policy, gateReq, { ...decision, approval: decision.approval }, context);
    if (verdict.allow) return undefined;
    return { text: verdict.reason, isError: true };
  }
  return { text: decision.reason, isError: true, ...(decision.approval !== undefined ? { approval: { id: decision.approval.id } } : {}) };
}
