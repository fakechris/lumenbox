import { createHash } from "node:crypto";
import { CHARS_PER_TOKEN } from "./compaction.ts";
import type { MemoryRecall } from "./memory.ts";

interface Reduction {
  outcome: "summary" | "trim" | "notSaved" | "images";
  covers: number; tokensBefore?: number; tokensAfter?: number; ms?: number;
}
function memory(selection: MemoryRecall) {
  return { body: selection.records.length, index: selection.omittedRecords?.length ?? 0,
    excluded: selection.excluded, method: selection.method };
}

// Compare only adjacent requests in the same execution. No histories or memory strings are stored.
export function contextObserver(personal: MemoryRecall, shared: MemoryRecall) {
  let previous: { system: string; tools: string; messages: number; model: string } | undefined;
  const reductions: Reduction[] = [];
  return {
    images(covers: number) { reductions.push({ outcome: "images", covers }); },
    reduced(event: Omit<Reduction, "outcome"> & { summarised: boolean }, saved: boolean) {
      const { covers, tokensBefore, tokensAfter, ms } = event;
      reductions.push({ outcome: !saved ? "notSaved" : event.summarised ? "summary" : "trim", covers, tokensBefore, tokensAfter, ms });
    },
    snapshot(system: string | readonly { text?: string }[], tools: readonly unknown[], messages: number,
      estimate: { total: number; floor: number }, model: string, trigger: number) {
      try {
        const text = typeof system === "string" ? system : system.map(block => block.text ?? "").join("");
        const definitions = tools.length ? JSON.stringify(tools) : "";
        const digest = (input: string) => createHash("sha256").update(input).digest("hex");
        const next = { system: digest(JSON.stringify(system)), tools: digest(definitions), messages, model };
        const change = previous && { system: previous.system !== next.system, tools: previous.tools !== next.tools,
          model: previous.model !== model, messageDelta: messages - previous.messages };
        previous = next;
        return {
          estimates: { instructions: Math.ceil(text.length / CHARS_PER_TOKEN), tools: Math.ceil(definitions.length / CHARS_PER_TOKEN),
            history: estimate.total - estimate.floor },
          trigger, messages, change, personal: memory(personal), shared: memory(shared), reductions: reductions.splice(0),
        };
      } catch { previous = undefined; reductions.length = 0; return undefined; }
    },
  };
}

export type ModelContext = ReturnType<ReturnType<typeof contextObserver>["snapshot"]>;
