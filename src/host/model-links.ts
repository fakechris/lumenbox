import type Anthropic from "@anthropic-ai/sdk";
import type { TaskBinding } from "./execution-binding.ts";
import type { Task } from "./tasks.ts";

export interface ResultRead { task: string; version?: string; file?: string }
export interface CallLinks {
  task?: string; fork?: string; parent?: TaskBinding["parent"];
  receipts?: string[]; included?: ResultRead[];
}

export function resultTracker() {
  const seen = new Map<string, ResultRead | null>();
  return {
    read(id: string, evidence: ResultRead) { seen.set(id, seen.has(id) ? null : evidence); },
    included(messages: readonly Anthropic.MessageParam[]) {
      if (!seen.size) return;
      const matches: ResultRead[] = [];
      for (const message of messages) {
        if (!Array.isArray(message.content)) continue;
        for (const part of message.content) {
          if (part.type !== "tool_result" || part.is_error) continue;
          const evidence = seen.get(part.tool_use_id);
          if (evidence) matches.push(evidence);
        }
      }
      return matches.length ? matches.slice(-16) : undefined;
    },
  };
}

export interface Access {
  task: (id: string) => Task | undefined;
  agent: (id: string) => boolean;
}

interface Attempt {
  agentId: string; conversation: string; turnId: string; workId?: string; id: string;
  at: number; result?: { durationMs: number }; links?: CallLinks; reads?: ResultRead[];
}

// IDs are durable evidence. Never attach a child by matching its name, timestamp or text.
export function relations(selected: Attempt[], all: Iterable<Attempt>, access: Access) {
  const cache = new Map<string, Task | undefined>();
  function task(id?: string) {
    if (!id) return;
    if (!cache.has(id)) {
      const row = access.task(id);
      cache.set(id, row && (!row.assigneeId || access.agent(row.assigneeId)) ? row : undefined);
    }
    return cache.get(id);
  }
  const tasks = new Set(selected.flatMap(row => task(row.links?.task)?.id ?? []));
  const parent = selected[0];
  const retrieved = new Set(selected.flatMap(row => visible(row.reads).map(item => item.task)));
  const receipts = new Set(selected.flatMap(row => row.links?.receipts ?? []));
  const children = [];
  let truncated = false;
  if (parent) for (const row of all) {
    const binding = row.links?.parent;
    const direct = binding && binding.turnId === parent.turnId && binding.conversation === parent.conversation &&
      selected.some(p => p.workId && p.workId === binding.workId) && binding.forkId && binding.forkId === row.links?.fork;
    const received = row.links?.fork && receipts.has(row.links.fork);
    const sameAgent = row.agentId === parent.agentId;
    if (!(sameAgent && (direct || received)) && (!row.links?.task || (!tasks.size && !retrieved.has(row.links.task)))) continue;
    const child = task(row.links?.task);
    const delegated = child?.origin?.parentId && tasks.has(child.origin.parentId) && child.requester === parent.agentId &&
      child.assigneeId === row.agentId && !tasks.has(child.id);
    const retrievedTask = child && retrieved.has(child.id) && child.assigneeId === row.agentId;
    if (!(sameAgent && (direct || received)) && !delegated && !retrievedTask) continue;
    if (row.links?.task && !child) continue;
    if (!access.agent(row.agentId)) continue;
    if (children.length >= 100) { truncated = true; break; }
    children.push({ id: row.id, agentId: row.agentId, turnId: row.turnId, at: row.at, durationMs: row.result?.durationMs,
      fork: row.links?.fork, task: child?.id, submitted: child?.delivery?.submitted === true,
      retrieved: !!retrievedTask, received: !!received && sameAgent, direct: !!direct && sameAgent, delegated: !!delegated });
  }
  function visible(items?: ResultRead[]) {
    return (items ?? []).filter(item => task(item.task)?.requester === parent?.agentId);
  }
  return { children, truncated, visible };
}
