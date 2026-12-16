import { withCheckpoint, type Checkpoint } from "./durable.ts";
import { policySource } from "./routine-authority.ts";
import type { ToolContext } from "./tools.ts";

/** Optional handoff. Nothing here is a receipt or an authorization source. */
export function progressReminder(chinese: boolean): string {
  return chinese
    ? '[宿主提示] 上下文可能很快压缩。需要交接时，可用 Checkpoint 保存名为 "progress" 的短记录，逐项保留精确编号、核实状态、关联回执或路径、未决项和下一步。保留已有证据。笔记本身不证明送达或授权。'
    : '[host] Context may be compacted soon. For continuity you can save a short Checkpoint named "progress" with exact item keys and their status, cursor, ' +
      'receipt IDs or paths, unresolved attempts and next step. Keep existing evidence. A note cannot prove delivery or grant permission.';
}

export function nearCompaction(history: number, trigger: number) {
  return trigger > 0 && history >= trigger * 0.7 && history < trigger;
}

export function saveCheckpoint(context: ToolContext, name: string, value: string, partial: boolean) {
  const { registry, agent, conversation } = context;
  const run = context.routineRunOf?.(conversation ?? "");
  const progressScope = name === "progress" && !context.routineParent && run?.state === "taken" &&
    run.id && run.id === context.routineRunId ? run.authority?.progressScope : undefined;
  const note: Checkpoint = { ...policySource(context), name, value, at: new Date().toISOString(), partial };
  const prior = registry.readDurableState(agent.id, conversation).checkpoints;
  if (progressScope) {
    registry.writeCheckpoints(agent.id, [...(prior ?? []), { ...note, progressScope }], conversation);
    return "Saved progress for this routine in this Box. Available after compaction and on later runs.";
  }
  const next = withCheckpoint(prior, note);
  registry.writeCheckpoints(agent.id, next, conversation);
  return `Checkpointed "${name}"${partial ? " (partial)" : " (final)"}. It is in your prompt from the next ` +
    `round and goes to the person if this turn stops before you reply. ${next.length} checkpoint(s) held.`;
}
