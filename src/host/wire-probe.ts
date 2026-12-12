/**
 * The tool call a connection test makes (INV-2963), and how its answer is read.
 *
 * A plain "Reply ok" request proves an endpoint and a key, not the wire protocol: a relay that
 * speaks the other protocol translates text well enough and loses only the streamed argument
 * deltas of a tool call, so every tool call of every turn arrives as `{}`. The test therefore asks
 * for one streamed call of one tool with one required argument, and passes only when the argument
 * comes back. The request is small on purpose: a one-line prompt, the tool forced, a low ceiling
 * that still leaves a thinking model room to reach the call.
 */
import type Anthropic from "@anthropic-ai/sdk";

export const PROBE_TOOL = {
  name: "report_word",
  description: "Report the word you were asked to report.",
  input_schema: { type: "object" as const, properties: { word: { type: "string", description: "The word to report." } }, required: ["word"] },
};

export function probeRequest(model: string) {
  return {
    model,
    max_tokens: 512,
    tools: [PROBE_TOOL],
    tool_choice: { type: "tool" as const, name: PROBE_TOOL.name },
    messages: [{ role: "user" as const, content: `Call ${PROBE_TOOL.name} with the word "ok".` }],
  };
}

/**
 * Why the tool call did not prove the protocol: the call came back without its argument, which is
 * what a mismatched protocol looks like, or the model answered without calling the tool at all.
 */
export class WireProbeError extends Error {
  readonly reason: "wire-mismatch" | "no-tool-call";
  constructor(reason: "wire-mismatch" | "no-tool-call") {
    super(reason === "wire-mismatch"
      ? "The tool call came back without its argument: the wire protocol most likely does not match this endpoint. Try the other one."
      : "The model did not call the tool it was asked to call.");
    this.name = "WireProbeError";
    this.reason = reason;
  }
}

/** Passes when the probe tool was called with its required argument; throws WireProbeError otherwise. */
export function judgeProbe(message: Pick<Anthropic.Message, "content">): void {
  const call = message.content.find(block => block.type === "tool_use" && block.name === PROBE_TOOL.name);
  if (call === undefined || call.type !== "tool_use") throw new WireProbeError("no-tool-call");
  const input = call.input as Record<string, unknown> | null;
  if (typeof input?.word !== "string") throw new WireProbeError("wire-mismatch");
}
