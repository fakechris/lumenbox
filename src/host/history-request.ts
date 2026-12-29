import type Anthropic from "@anthropic-ai/sdk";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { personMessage, type WorkStamp } from "../agents/work-attention.ts";
import { hostTokens } from "../config.ts";
import { turnPrecheck, type HistoryPolicy } from "./history-precheck.ts";

interface Observation {
  work: string;
  version: "history-v1";
  outcome: "hit" | "no-match" | "denied" | "read" | "unavailable";
  ms: number;
  bytes: number;
  extraCalls: 0;
}
export interface PersonalHistory {
  historyPin?: (person: string | undefined) => string | undefined;
  mayDrive?: (agent: string, id: string) => boolean | undefined;
  observeHistory?: (row: Observation) => void;
}
type Policy = { allow: HistoryPolicy; held: () => ReadonlyMap<string, string>; report?: PersonalHistory["observeHistory"] };

export function historyFor(options: PersonalHistory, first: InboundMessage | undefined, held: () => ReadonlyMap<string, string>): Policy | undefined {
  const pin = first?.work?.historyLab;
  if (!pin || !first.personId || !personMessage(first)) return;
  return {
    allow: ({ person, agent }) => person === first.personId && first.work?.owner === agent &&
      options.historyPin?.(person) === pin && options.mayDrive?.(agent, person) === true,
    held: () => new Map([...held(), ...hostTokens()]),
    report: options.observeHistory,
  };
}

type Message = Anthropic.MessageParam;

/** Only the outgoing copy gets excerpts. Hooks, captures and stored results see a receipt. */
export function historyRequest(policy: Policy, registry: AgentRegistry, agent: string, conversation: string,
    work: WorkStamp | undefined, person: string | undefined, current: string, query: string) {
  let prior: ReturnType<typeof turnPrecheck>;
  const reads = new Map<string, string>();
  const report = (outcome: Observation["outcome"], start: number, text = "") => {
    try {
      policy.report?.({ work: work?.id ?? current, version: "history-v1", outcome,
        ms: performance.now() - start, bytes: Buffer.byteLength(text), extraCalls: 0 });
    } catch { /* Diagnostics cannot interrupt a task. */ }
  };
  return {
    reader(id: string) {
      return (pointer: string) => {
        const start = performance.now();
        if (!prior?.read(pointer)) { report("unavailable", start); return; }
        reads.set(id, pointer);
        return "[Read earlier message]";
      };
    },
    request(messages: Message[], opening: boolean): Message[] {
      const last = messages.at(-1);
      if (last?.role !== "user") return messages;
      const start = performance.now();
      const replace = (content: Message["content"]) => [...messages.slice(0, -1), { ...last, content }];
      if (opening) {
        let denied = false;
        prior = turnPrecheck(registry, agent, conversation, current, person, query, () => JSON.stringify(messages),
          scope => {
            if ((!work || (work.owner === agent && registry.contextStore(agent, work.conversation).current().epoch === work.epoch)) &&
                policy.allow(scope)) return true;
            denied = true;
            return false;
          }, policy.held);
        report(prior ? "hit" : denied ? "denied" : "no-match", start, prior?.text);
        if (!prior) return messages;
        return replace(typeof last.content === "string" ? last.content + prior.text :
          [...last.content, { type: "text", text: prior.text }]);
      }
      if (!reads.size || !Array.isArray(last.content)) return messages;
      return replace(last.content.map(block => {
        if (block.type !== "tool_result" || block.is_error) return block;
        const pointer = reads.get(block.tool_use_id);
        if (!pointer) return block;
        const text = prior?.read(pointer);
        report(text ? "read" : "unavailable", start, text);
        return text ? { ...block, content: text } : { ...block, content: "Earlier message unavailable.", is_error: true };
      }));
    },
  };
}
