import type Anthropic from "@anthropic-ai/sdk";
import { rmSync } from "node:fs";
import { AgentRegistry } from "../../agents/registry.ts";
import { tempDir } from "../../testing/temp-dir.ts";

export interface Capture {
  params: Anthropic.MessageCreateParams[];
}

export function message(
  content: Anthropic.ContentBlock[],
  stopReason: Anthropic.Message["stop_reason"] = "end_turn"
): Anthropic.Message {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  } as unknown as Anthropic.Message;
}

export function textBlock(text: string): Anthropic.ContentBlock {
  return { type: "text", text, citations: null } as Anthropic.ContentBlock;
}

export function fixture() {
  const root = tempDir("agentbox-turn-");
  const registry = new AgentRegistry(root);
  return { registry, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
