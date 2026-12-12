/**
 * A routine's declared send made with a bare shell command goes through the same gate (INV-2972).
 *
 * A routine declares where it sends (`outbound: send_alert:dingtalk:cid_ops` in its SKILL.md), and
 * SendRoutineMessage holds that send to a person's grant for this version of the routine. A shell
 * command reaches the same chat with no tool in between — the incident's path — so before the gate
 * judges a `bash` call in a routine's conversation, the host asks whether the command is that send:
 * it names a declared target, or runs one of the routine's own files that names one. If it is, the
 * call carries the routine's declaration and the hash of its files read now, and the gate decides it
 * like any declared send: refused without a grant for this exact version, and with one still subject
 * to every other question the gate asks.
 *
 * What this does not see: a target assembled at run time (an environment variable, a file outside
 * the routine's folder, a download, a string built in the shell). That is egress in general, not the
 * routine's declared step.
 */

import type { PolicyRequest } from "./policy.ts";
import type { RoutineOutboundAction, RoutineOutboundDeclaration } from "./routine-grants.ts";
import { ROUTINE_OUTBOUND_TOOL } from "./routine-outbound.ts";
import { markRoutineParked } from "./routine-outcome.ts";
import { isRoutineConversation, routineOfConversation } from "./routine-session.ts";
import type { ToolContext } from "./tools.ts";

type ToolRequest = Extract<PolicyRequest, { kind: "tool" }>;

/** Whether `text` holds `word` standing on its own: not inside a longer identifier. */
export function namesWord(text: string, word: string): boolean {
  if (word === "") return false;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}($|[^A-Za-z0-9_-])`).test(text);
}

/** The declarations a command reaches: named in it, or named in one of the routine's files that it names. */
export function declarationsReached(
  command: string,
  declared: readonly RoutineOutboundDeclaration[],
  routine: { dir: string; files: Readonly<Record<string, string>> }
): RoutineOutboundDeclaration[] {
  const named = (text: string) => declared.filter(item => namesWord(text, item.target));
  const direct = named(command);
  if (direct.length > 0) return direct;
  for (const [name, content] of Object.entries(routine.files)) {
    // SKILL.md names its targets in its own frontmatter; reading it is not sending.
    if (name === "SKILL.md") continue;
    const path = name.startsWith("/") ? name : `${routine.dir}/${name}`;
    const base = name.slice(name.lastIndexOf("/") + 1);
    if (!(command.includes(path) || namesWord(command, name) || namesWord(command, base))) continue;
    const through = named(content);
    if (through.length > 0) return through;
  }
  return [];
}

/**
 * The gate request for a tool call, with the routine's declared send attached when a shell command in
 * a routine's conversation is one; or the refusal when it is and no grant covers it.
 */
export async function routineShellGate(request: ToolRequest, context: ToolContext): Promise<{ request: ToolRequest } | { refused: string }> {
  const conversation = context.conversation ?? "";
  const bridge = context.routineOutbound, policy = context.policy;
  if (request.tool !== "bash" || !isRoutineConversation(conversation) || bridge === undefined || policy === undefined) return { request };
  const slug = routineOfConversation(conversation);
  if (slug === undefined) return { request };
  const declared = await bridge.declared(slug, context.agent.id);
  if (declared === undefined) return { request };
  const resolved = await bridge.resolve(slug, context.agent.id);
  if (resolved === undefined) return { request };
  const command = String(request.input.command ?? "");
  const reached = declarationsReached(command, declared, resolved);
  if (reached.length === 0) return { request };
  const sendInstead = `Send it with ${ROUTINE_OUTBOUND_TOOL}: the host holds it in the Outbox for a person to approve this version of the routine. Nothing was sent.`;
  // A refused send blocks the run, on the Run as it is refused: a `done` declared later in the run does not undo it (INV-2973).
  const refuse = (refused: string) => {
    markRoutineParked(context.routineRunOf, conversation, { reason: `a shell send to a declared chat was refused: ${refused.replace(/^Outcome: refused — /, "").slice(0, 200)}` });
    return { refused };
  };
  if (resolved.unverified !== undefined) {
    return refuse(`Outcome: refused — this command sends to a chat routine "${slug}" declares, and the routine could not be verified on disk (${resolved.unverified}). ${sendInstead}`);
  }
  const checks = reached.map(item => ({ slug: resolved.slug, contentHash: resolved.contentHash, action: item.action as RoutineOutboundAction, channel: item.channel, target: item.target }));
  for (const check of checks) {
    const verdict = policy.checkRoutineOutbound({ ...check, agentId: context.agent.id });
    if (!verdict.allowed) return refuse(`Outcome: refused — ${verdict.message} ${sendInstead}`);
  }
  // Every target it reaches is granted; the gate re-checks the first and asks everything else it asks of a command.
  return { request: { ...request, routineOutbound: checks[0]! } };
}
