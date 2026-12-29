import type Anthropic from "@anthropic-ai/sdk";
import type { InboundMessage } from "../agents/admitted-message.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { personMessage, type WorkStamp } from "../agents/work-attention.ts";
import { hostTokens } from "../config.ts";
import { turnPrecheck, type HistoryPolicy, type HistorySource } from "./history-precheck.ts";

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
  mayRecall?: (agent: string, id: string) => boolean | undefined;
  observeHistory?: (row: Observation) => void;
}
type Policy = { allow: HistoryPolicy; held: HistorySource["held"]; report?: PersonalHistory["observeHistory"] };

export function historyFor(options: PersonalHistory, first: InboundMessage | undefined, held: () => ReadonlyMap<string, string>): Policy | undefined {
  const pin = first?.work?.historyLab;
  if (!pin || !first.personId || !personMessage(first)) return;
  return {
    allow: ({ person, agent }) => person === first.personId && first.work?.owner === agent &&
      options.historyPin?.(person) === pin && options.mayRecall?.(agent, person) === true,
    held: () => [...held(), ...hostTokens()],
    report: options.observeHistory,
  };
}

type Message = Anthropic.MessageParam;

/** Only the outgoing copy gets excerpts. Hooks, captures and stored results see a receipt. */
export function historyRequest(policy: Policy, registry: AgentRegistry, agent: string, conversation: string,
    work: WorkStamp, person: string | undefined, current: string, query: string) {
  let prior: ReturnType<typeof turnPrecheck>;
  const receipt = "[Read earlier message]";
  const reads = new Map<string, string>();
  const report = (outcome: Observation["outcome"], start: number, text = "") => {
    try {
      policy.report?.({ work: work.id, version: "history-v1", outcome,
        ms: performance.now() - start, bytes: Buffer.byteLength(text), extraCalls: 0 });
    } catch { /* Diagnostics cannot interrupt a task. */ }
  };
  return {
    answered() { reads.clear(); },
    reader(id: string) {
      return (pointer: string) => {
        const start = performance.now();
        if (!prior?.read(pointer)) { report("unavailable", start); return; }
        reads.set(id, pointer);
        return receipt;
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
            if (work.owner === agent && registry.contextStore(agent, work.conversation).current().epoch === work.epoch &&
                policy.allow(scope)) return true;
            denied = true;
            return false;
          }, policy.held);
        report(prior ? "hit" : denied ? "denied" : "no-match", start, prior?.text);
        if (!prior) return messages;
        return replace(typeof last.content === "string" ? last.content + prior.text :
          [...last.content, { type: "text", text: prior.text }]);
      }
      if (!reads.size) return messages;
      // An interruption can add a user message after the results. Never edit an older batch.
      const boundary = messages.findLastIndex(message => message.role === "assistant");
      return messages.map((message, index) => {
        if (index <= boundary || message.role !== "user" || !Array.isArray(message.content)) return message;
        const content = message.content.map(block => {
          if (block.type !== "tool_result" || block.is_error || !Array.isArray(block.content)) return block;
          const pointer = reads.get(block.tool_use_id), first = block.content[0];
          if (!pointer || first?.type !== "text" || !first.text.startsWith(receipt)) return block;
          const text = prior?.read(pointer);
          report(text ? "read" : "unavailable", start, text);
          const updated = { ...first, text: (text ?? "Earlier message unavailable.") + first.text.slice(receipt.length) };
          return { ...block, ...(!text && { is_error: true }), content: [updated, ...block.content.slice(1)] };
        });
        return { ...message, content };
      });
    },
  };
}
