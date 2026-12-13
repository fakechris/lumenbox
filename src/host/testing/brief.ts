import { briefInstruction } from "../work-brief.ts";

// Scripted clients have a separate, tool-free response for interpreting the request.
export function neutralBrief(system: unknown) {
  if (system !== briefInstruction) return;
  const text = JSON.stringify({ offline: false, adviceOnly: false, signOff: false, independent: false, fileDelivery: false });
  return { id: "brief", type: "message", role: "assistant", model: "scripted", content: [{ type: "text" as const, text }],
    stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
}
