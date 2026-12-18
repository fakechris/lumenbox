/**
 * Small pure pieces of a turn (split from turn.ts for size): what the risky-call classifier is
 * shown, the digests of the tool list and the prompt, and the note about a message that arrived
 * while the turn was answering.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import type { InboundMessage } from "../agents/bus.ts";
import type { ReviewInput } from "./auto-review.ts";
import { givesTasks, inboundChannel } from "./model-text.ts";
import { personMessage } from "../agents/work-attention.ts";
import { personAuthoredText, type HistoryEntry } from "./compaction.ts";
import type { TranscriptEntry } from "./turn.ts";

/**
 * What the classifier is shown for one call: the person's words in this conversation as the only
 * trusted block, and everything else — teammates' messages, the agent's own narration this
 * turn — as untrusted. Wake prompts are teammates speaking and go on the untrusted side even
 * though the transcript stores them as user entries.
 */
export function reviewInputFor(options: {
  agentName: string;
  inbound: readonly InboundMessage[];
  transcript: readonly TranscriptEntry[];
  messages: readonly Anthropic.MessageParam[];
  tool: string;
  input: Record<string, unknown>;
  why: string;
}): ReviewInput {
  const trusted: string[] = [];
  const untrusted: string[] = [];
  // A template setup cue is a user entry too, and its names — the template's, its creator's, its
  // skills' — are third-party text; it goes on the untrusted side with the wakes.
  // Which side a text goes on is the channel table's call (model-text.ts, INV-1579): only a person's own words give tasks.
  for (const entry of options.transcript) {
    if (entry.role !== "user" || "kind" in entry || typeof entry.text !== "string") continue;
    const own = personAuthoredText(entry as HistoryEntry);
    if (own !== undefined) trusted.push(own);
    if (own !== entry.text) untrusted.push(entry.text);
  }
  // The turn's own messages are usually already the transcript's last entries; only what is not
  // there yet is added, so nothing is shown to the classifier twice.
  for (const message of options.inbound) {
    const side = personMessage(message) && (message.admissionKind === "person" || givesTasks(inboundChannel(message))) ? trusted : untrusted;
    if (!trusted.includes(message.text) && !untrusted.includes(message.text)) side.push(message.text);
  }
  for (const message of options.messages) {
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    for (const block of message.content) {
      if (block.type === "text" && block.text.trim() !== "") untrusted.push(block.text);
    }
  }
  return {
    agentName: options.agentName,
    trusted: trusted.slice(-12),
    untrusted: untrusted.slice(-12),
    tool: options.tool,
    input: options.input,
    why: options.why,
  };
}

/**
 * The tool definitions as one stable string, for the `tools` segment of the prompt fingerprint
 * (INV-782). Sorted by name and with every object's keys sorted, so the digest answers "is this
 * the same tool set" and not "were they assembled in the same order".
 */
export function toolsFingerprintOf<T extends { name: string }>(tools: readonly T[]): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value as Record<string, unknown>)
              .sort()
              .map(key => [key, canonical((value as Record<string, unknown>)[key])])
          )
        : value;
  return JSON.stringify([...tools].sort((a, b) => a.name.localeCompare(b.name)).map(canonical));
}

/** A short, stable digest of an assembled prompt, for the turn ledger's `promptHash`. */
export function promptHashOf(...parts: readonly string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\u0000");
  return hash.digest("hex").slice(0, 16);
}

/**
 * The one look a turn takes at what the person wrote while it was answering (INV-1189). Their
 * message is answered in its own turn; this only lets the reply about to go out stop being wrong.
 */
export function newerMessageNote(texts: readonly string[], chinese: boolean): string {
  const quoted = texts.map(text => `> ${text.replace(/\n/g, "\n> ")}`).join("\n\n");
  return chinese
    ? `[newer message] 你在作答时，对方又发来了：\n\n${quoted}\n\n这条会在本回合之后单独处理，现在不要回答它。只在你即将发出的回复因此变错或已不需要时修改或加一句说明；否则把回复原样再给一次。不要调用工具。`
    : `[newer message] While you were answering, the person wrote:\n\n${quoted}\n\nIt will be answered in its own turn right after this one — do not answer it now. ` +
      "Revise or annotate the reply you are about to send only if it is now wrong or no longer needed; otherwise give it again unchanged. No tools.";
}
