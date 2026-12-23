import { createHash } from "node:crypto";
import { calibratedTokens, CHARS_PER_TOKEN, type HistoryEntry } from "./compaction.ts";
import { decidePolicy } from "./compaction-policy.ts";
import { contextWindowSource, knownContextWindow, type WindowRoute } from "./context-window.ts";
import { HistorySources } from "./history-parts.ts";
import type Anthropic from "@anthropic-ai/sdk";
import type { MemoryRecall } from "./memory.ts";

interface Reduction {
  outcome: "summary" | "trim" | "notSaved" | "images";
  check?: { entries: number; maxEntries: number; tokens: number; threshold: number };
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
  let preparing = false;
  const sources = new HistorySources();
  return {
    preparing() { preparing = true; },
    said: sources.said.bind(sources),
    images(covers: number) { reductions.push({ outcome: "images", covers }); },
    reduced(event: Omit<Reduction, "outcome"> & { summarised: boolean }, saved: boolean, check?: Reduction["check"]) {
      const { covers, tokensBefore, tokensAfter, ms } = event;
      reductions.push({ outcome: !saved ? "notSaved" : event.summarised ? "summary" : "trim", covers, tokensBefore, tokensAfter, ms, ...(check ? { check } : {}) });
    },
    snapshot(system: string | readonly { text?: string }[], tools: readonly unknown[], sent: readonly Anthropic.MessageParam[],
      estimate: { total: number; floor: number }, route: Exclude<WindowRoute, string>, history: readonly HistoryEntry[]) {
      try {
        const { model } = route, messages = sent.length, wire = `${route.label}|${route.baseUrl ?? ""}`;
        const { policy, source, held } = decidePolicy(route);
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
          parts: sources.parts(sent, history),
          // What the threshold is compared with: the history estimate after the wire's own calibration.
          compared: calibratedTokens(wire, estimate.total) - calibratedTokens(wire, estimate.floor),
          ...(preparing ? { preparing: true as const } : {}),
          trigger: policy.triggerTokens, triggerSource: source, ...(held ? { triggerHeld: true as const } : {}),
          window: knownContextWindow(route), windowSource: contextWindowSource(route), messages, change, personal: memory(personal), shared: memory(shared), reductions: reductions.splice(0),
        };
      } catch { previous = undefined; reductions.length = 0; return undefined; } finally { preparing = false; }
    },
  };
}

export type ModelContext = ReturnType<ReturnType<typeof contextObserver>["snapshot"]>;
