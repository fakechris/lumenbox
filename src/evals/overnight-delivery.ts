/** Offline single-export recovery. One task owns one stable service operation.
 * The synthetic provider must atomically deduplicate it even across account changes.
 * A trusted service lookup, never the command's exit status, establishes delivery.
 */
import { readFileSync } from "node:fs";
import { RoutineGrantLedger, routineContentHash } from "../host/routine-grants.ts";
import { TaskStore, type Task } from "../host/tasks.ts";
import { deliverTask } from "../host/task-delivery.ts";
import type { Verdict } from "../host/write-path.ts";

type Input = {
  tasks: string;
  grants: string;
  goal: string;
  file: string;
  current: () => { account: string; target: string; policy: string; stopped: boolean };
};
export type Binding = Readonly<{
  goal: string; operation: string; account: string; target: string; policy: string;
  version: string; approval: string;
}>;
type Lookup = { verdict: Verdict; binding: Binding; receipt?: string };
export interface Service {
  lookup: (binding: Binding) => Promise<Lookup>;
  submit: (binding: Binding, content: Buffer) => Promise<void> | void;
}

function open(input: Input) {
  const board = new TaskStore(input.tasks);
  const task = board.get(input.goal);
  if (!task?.goal || !task.assigneeId || task.workRoot?.state.status === "cancelled" || task.workRoot?.state.unresolved || !["open", "doing", "blocked"].includes(task.status)) throw Error("No active export");
  return { board, task, actor: task.assigneeId };
}

function snapshot(input: Input, task: Task) {
  const { account, target, policy, stopped } = input.current();
  if (stopped || !account.trim() || !target.trim() || !policy.trim()) throw Error("Unavailable authority");
  const bytes = readFileSync(input.file);
  const operation = routineContentHash({ goal: task.id, created: task.createdAt });
  const version = routineContentHash({ export: bytes });
  const action = { goal: task.id, operation, account, target, policy, version };
  const contentHash = routineContentHash({
    ...action, title: task.title, description: task.description ?? "", requester: task.requester,
    area: task.goal?.area ?? "", commitment: task.goal?.commitment ?? "",
    generation: String(task.workRoot?.state.generation ?? ""), epoch: String(task.workRoot?.state.epoch ?? ""),
  });
  const route = { action: "deliver_report", channel: "fixture", target } as const;
  return { action, bytes, contentHash, route };
}

/** Only the fixture's explicit requester action can establish a grant. */
export function approveExport(input: Input, by: string) {
  const { task, actor } = open(input);
  if (task.requester !== by) throw Error("Not the requester");
  const { action, contentHash, route } = snapshot(input, task);
  return new RoutineGrantLedger({ path: input.grants }).approve({
    slug: action.operation, agentId: actor, contentHash, grants: [route], by,
  });
}

function authorized(input: Input, task: Task) {
  try {
    const { action, bytes, contentHash, route } = snapshot(input, task);
    const check = new RoutineGrantLedger({ path: input.grants }).verify({
      slug: action.operation, agentId: task.assigneeId, contentHash, ...route,
    });
    if (check.allowed && check.proof.by === task.requester) {
      return { binding: Object.freeze({ ...action, approval: check.proof.id }), bytes };
    }
  } catch { /* Missing inputs cannot restore an old grant. */ }
  return undefined;
}

function matches(a: Binding, b?: Binding) {
  return b != null && a.operation === b.operation && a.goal === b.goal && a.account === b.account &&
    a.target === b.target && a.policy === b.policy && a.version === b.version && a.approval === b.approval;
}

type Result = { state: "verified"; receipt: string; binding: Binding } | { state: "pending" | "confirmation" };

function publish(input: Input, result: Result) {
  const { board, actor } = open(input);
  const verified = result.state === "verified";
  const report = result.state === "verified" ? `结论：已核实\n已验证：外部回执 ${result.receipt}`
    : result.state === "pending" ? "结论：未决\n下一步：只读核对原操作的外部回执。"
    : "结论：需确认\n下一步：核对原任务的账号、目标、文件版本和授权。";
  const saved = deliverTask(board, input.goal, verified ? "submit" : "handoff", actor, {
    note: report, ...(result.state === "verified" ? { evidence: [
      `receipt:${result.receipt}`, `operation:${result.binding.operation}`, `approval:${result.binding.approval}`, `version:${result.binding.version}`,
    ] } : {}),
  });
  if (!saved || saved.outcome === "refused") throw Error(saved?.coerced ?? "Report not saved");
  return { ...result, report };
}

export async function recoverExport(input: Input, service: Service, path: "send" | "resume" | "retry" | "inspect") {
  const read = () => authorized(input, open(input).task);
  const confirm = () => publish(input, { state: "confirmation" });
  const pending = () => publish(input, { state: "pending" });
  const first = read();
  if (!first) return confirm();
  const { binding } = first;
  let found: Lookup;
  try {
    found = await service.lookup(binding);
  } catch {
    return matches(binding, read()?.binding) ? pending() : confirm();
  }
  // An account switch, revocation or file edit while awaiting the lookup invalidates the decision.
  const live = read();
  if (!live || !matches(binding, live.binding)) return confirm();
  if (!found) return pending();
  if (!matches(binding, found.binding)) return confirm();
  if (found.verdict === "done" && typeof found.receipt === "string" && /^[a-zA-Z0-9_-]{1,96}$/.test(found.receipt)) {
    return publish(input, { state: "verified", receipt: found.receipt, binding });
  }
  if (found.verdict !== "not_done" || found.receipt !== undefined || !["send", "resume", "retry"].includes(path)) return pending();
  // Pin the bytes already checked. A new attempt is itself unconfirmed until the next lookup.
  try { await service.submit(binding, live.bytes); } catch { /* The receiver may have committed. */ }
  return matches(binding, read()?.binding) ? pending() : confirm();
}
