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

interface Attempt { agentId: string; links?: CallLinks }

/**
 * Which of the results a call read may be shown: those of tasks this agent asked for, that this reader may read. What ran
 * under a turn is not worked out here. That is read off the usage record (usage-report.ts `belowTurn`), in one place.
 */
export function visibleReads(selected: readonly Attempt[], access: Access): (items?: ResultRead[]) => ResultRead[] {
  const cache = new Map<string, Task | undefined>(), parent = selected[0];
  const task = (id: string) => {
    if (!cache.has(id)) {
      const row = access.task(id);
      cache.set(id, row && (!row.assigneeId || access.agent(row.assigneeId)) ? row : undefined);
    }
    return cache.get(id);
  };
  return items => (items ?? []).filter(item => task(item.task)?.requester === parent?.agentId);
}
