import { agentboxHome } from "../config.ts";
import type Anthropic from "@anthropic-ai/sdk";
import { KEPT_POINTER_PATTERN } from "./fetched.ts";

/** This marker belongs to the host archive. Box spool notices have a different
 * wire format and must keep their real paths. No path is opened from text. */
const archive = new RegExp(KEPT_POINTER_PATTERN.source, "g");

// Old summaries can contain both a marker and a second, bare copy of its path.
// Only mask archive filenames in generated summaries, never authored requests.
export function previousSummary(text: string): string {
  const shown = archiveView(text);
  if (!shown.includes("/results/") && !shown.includes("/fetched/")) return shown;
  let home: string;
  try { home = agentboxHome().replace(/\/$/, ""); }
  catch { return shown; }
  if (!home) return shown;
  return shown.split(home + "/").map((part, i) => {
    if (i === 0) return part;
    const file = /^(?:results|fetched)\/\d{4}-\d{2}\/[^\s"'<>]+?\.(?:txt|md)\b/.exec(part);
    return file ? "[host archive outside this Box]" + part.slice(file[0].length) : home + "/" + part;
  }).join("");
}

export function archiveView(text: string, call?: string, readKept = false): string {
  return text.replace(archive, (marker: string, _path: string, chars: string, digest: string) => {
    const output = marker.startsWith("[full output kept:");
    const lookup = output && call && readKept
      ? `ReadKept ${JSON.stringify({ call })} if needed, use from/to for ranges`
      : "archive outside this Box";
    return `[excerpt; ${chars} chars in host archive, sha256 ${digest}; ${lookup}]`;
  });
}

/** Run after matching the first live result against the original pointer.
 * Build fresh blocks so request formatting never edits the transcript. */
export function showEvidence(messages: Anthropic.MessageParam[], readKept: boolean): void {
  for (const message of messages) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    message.content = message.content.map(block => {
      if (block.type !== "tool_result") return block;
      const render = (text: string) => archiveView(text, block.tool_use_id, readKept);
      if (typeof block.content === "string") return { ...block, content: render(block.content) };
      if (!block.content) return block;
      return { ...block, content: block.content.map(part =>
        part.type === "text" ? { ...part, text: render(part.text) } : part) };
    });
  }
}
