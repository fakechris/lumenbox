/** Private, short-lived comparison data. Only the category and 1-based positions leave the process. */
export type WireMessage = { role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: unknown; reasoning_content?: unknown };
type Category = "user" | "assistant" | "toolCall" | "toolResult" | "thinking" | "image" | "other";
export type MessageDifference = { index: number; block?: number; from: Category | "end"; to: Category | "end"; shorterResult?: true };
type Digest = (value: unknown) => string;
type Part = { digest: string; kind: Category; id?: string; length?: number };
const category = (m: WireMessage): Category => m.role === "tool" ? "toolResult"
  : m.role === "assistant" || m.role === "user" ? m.role : "other";
function part(value: unknown, digest: Digest, fallback: Category): Part {
  const b = value as { type?: string; tool_use_id?: unknown; content?: unknown };
  const kind = b?.type === "tool_result" ? "toolResult" : b?.type === "tool_use" ? "toolCall"
    : b?.type === "thinking" || b?.type === "redacted_thinking" ? "thinking"
    : b?.type === "image" || b?.type === "image_url" ? "image" : fallback;
  return { digest: digest(value), kind, ...(kind === "toolResult" ? result(b.tool_use_id, b.content, digest) : {}) };
}
function result(id: unknown, content: unknown, digest: Digest) {
  return typeof id === "string" && id && typeof content === "string" ? { id: digest(id), length: content.length } : {};
}

export function messageSketch(m: WireMessage, digest: Digest, budget: { left: number }) {
  const raw = digest(m), kind = category(m);
  let content = m.content;
  let parts = content;
  // Only strip block-level annotations. A tool argument named cache_control is real content.
  if (Array.isArray(content) && (content.length === 1 || content.some(b => b?.cache_control !== undefined))) {
    content = content.map(b => {
      if (!b || typeof b !== "object" || !Object.hasOwn(b, "cache_control")) return b;
      const { cache_control: _mark, ...rest } = b;
      return rest;
    });
    parts = content;
    // The Claude adapter wraps a string as one text block when it marks it.
    if (Array.isArray(content) && content.length === 1 && content[0]?.type === "text"
      && typeof content[0].text === "string" && Object.keys(content[0]).length === 2) content = content[0].text;
  }
  const normalized = content === m.content ? raw : digest({ ...m, content });
  let withoutTail: string | undefined, outside: string | undefined;
  if (kind === "user" && typeof content === "string") {
    const cut = content.lastIndexOf("\n\n<host_context>\n");
    const end = content.lastIndexOf("</host_context>");
    if (cut >= 0 && end > cut) {
      withoutTail = digest({ ...m, content: content.slice(0, cut) });
      outside = digest({ ...m, content: [content.slice(0, cut), content.slice(end + "</host_context>".length)] });
    }
  }
  const blocks = Array.isArray(parts) && parts.length <= budget.left ? parts.map(b => part(b, digest, kind)) : undefined;
  budget.left -= blocks?.length ?? 0;
  return { raw, normalized, kind, withoutTail, outside, blocks,
    calls: m.tool_calls === undefined ? undefined : digest(m.tool_calls),
    reasoning: m.reasoning_content === undefined ? undefined : digest(m.reasoning_content),
    ...(kind === "toolResult" ? result(m.tool_call_id, content, digest) : {}) };
}
type Sketch = ReturnType<typeof messageSketch>;
function change(index: number, a?: Omit<Part, "digest">, b?: Omit<Part, "digest">): MessageDifference {
  const shorter = a?.id && a.id === b?.id && a.length !== undefined && b.length !== undefined && b.length < a.length;
  return { index, from: a?.kind ?? "end", to: b?.kind ?? "end", ...(shorter ? { shorterResult: true } : {}) };
}
export function difference(index: number, a: Sketch, b?: Sketch): MessageDifference {
  if (b && a.kind === b.kind) {
    if (a.blocks && b.blocks) {
      for (let i = 0; i < Math.max(a.blocks.length, b.blocks.length); i++) {
        if (a.blocks[i]?.digest !== b.blocks[i]?.digest) return { ...change(index, a.blocks[i], b.blocks[i]), block: i + 1 };
      }
    }
    if (a.calls !== b.calls) return { index, from: a.calls ? "toolCall" : a.kind, to: b.calls ? "toolCall" : b.kind };
    if (a.reasoning !== b.reasoning) return { index, from: a.reasoning ? "thinking" : a.kind, to: b.reasoning ? "thinking" : b.kind };
  }
  return change(index, a, b);
}
