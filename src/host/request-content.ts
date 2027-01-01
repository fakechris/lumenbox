import type Anthropic from "@anthropic-ai/sdk";

// Number only surviving images, within one batch, in the order sent. Source
// positions count failed results too. Never parse a path or an instruction out
// of a tool's text. The original result still carries its authorized file name.
export function imageLabels(content: Anthropic.ContentBlockParam[], base64Only = false) {
  const labels = new Map<Anthropic.ToolResultBlockParam, string[]>();
  let position = 0, ordinal = 0;
  for (const block of content) {
    if (block.type !== "tool_result") continue;
    position++;
    if (!Array.isArray(block.content)) continue;
    const rows: string[] = [];
    for (const part of block.content) {
      if (part.type !== "image" || (base64Only && part.source.type !== "base64")) continue;
      rows.push(`Image ${++ordinal} from tool result ${position}`);
    }
    if (rows.length) labels.set(block, rows);
  }
  if (ordinal < 2) labels.clear();
  return labels;
}

// Project at send time, after compaction and image removal. Chat completions
// moves images into a separate user message and labels them at that boundary.
export function labelToolImages(messages: Anthropic.MessageParam[], wire?: string): Anthropic.MessageParam[] {
  if (wire === "openai") return messages;
  return messages.map(message => {
    if (message.role !== "user" || !Array.isArray(message.content)) return message;
    const labels = imageLabels(message.content);
    if (!labels.size) return message;
    return { ...message, content: message.content.map(block => {
      if (block.type !== "tool_result" || !Array.isArray(block.content)) return block;
      const rows = labels.get(block);
      if (!rows) return block;
      const content: typeof block.content = [];
      let index = 0;
      for (const part of block.content) {
        if (part.type === "image") content.push({type:"text", text: rows[index++]!});
        content.push(part);
      }
      return {...block, content};
    }) };
  });
}

export function appendUserNudge(messages: Anthropic.MessageParam[], text: string): void {
  const nudge: Anthropic.TextBlockParam = { type: "text", text };
  const last = messages.at(-1);
  if (last?.role !== "user") messages.push({ role: "user", content: [nudge] });
  else last.content = typeof last.content === "string" ? [{ type: "text", text: last.content }, nudge] : [...last.content, nudge];
}
