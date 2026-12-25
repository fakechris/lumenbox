/**
 * The tools a delegated engine's model asked for, and the results the engine brought back, read off the traffic the relay
 * forwards (INV-3590). Names and ids only: no argument and no result text is read out of here, and nothing is changed on
 * the way through.
 *
 * A call and its result are matched by the id the provider gave the call, never by order or time. What is not one of the
 * shapes below is not a tool call: an answer nobody can read says nothing, and nothing is guessed from it.
 *
 * | wire             | the model asks                                              | the engine answers                                   |
 * | ---------------- | ----------------------------------------------------------- | ---------------------------------------------------- |
 * | Anthropic        | a `tool_use` block: whole, or a stream's `content_block`     | a `tool_result` block, `is_error` when it failed      |
 * | Chat Completions | `tool_calls` on a message, or on a stream's first delta      | a `tool` message: the wire does not say how it went  |
 * | Responses        | a `function_call` item: in `output`, or a stream's `item`    | a `function_call_output` item: nor does this one     |
 */

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

export interface AskedTool { use: string; name?: string }
/** `failed` is absent when the wire does not say how the tool went. */
export interface AnsweredTool { use: string; failed?: boolean }

function asksIn(event: Raw, take: (use: unknown, name: unknown) => void): void {
  for (const block of [...list(event.content), event.content_block, ...list(record(event.message)?.content)]) {
    const one = record(block);
    if (one?.type === "tool_use") take(one.id, one.name);
  }
  for (const choice of list(event.choices)) {
    const one = record(choice);
    for (const call of [...list(record(one?.message)?.tool_calls), ...list(record(one?.delta)?.tool_calls)]) take(record(call)?.id, record(record(call)?.function)?.name);
  }
  for (const item of [...list(event.output), event.item, ...list(record(event.response)?.output)]) {
    const one = record(item);
    if (one?.type === "function_call") take(one.call_id, one.name);
  }
}

/** The tool calls in what a provider answered, whole or streamed, each once. */
export function toolsAsked(body: string): AskedTool[] {
  const found = new Map<string, AskedTool>();
  const take = (use: unknown, name: unknown) => {
    const id = text(use), named = text(name) ?? (id === undefined ? undefined : found.get(id)?.name);
    if (id !== undefined) found.set(id, { use: id, ...(named !== undefined ? { name: named } : {}) });
  };
  const read = (source: string): boolean => {
    try { const event = record(JSON.parse(source)); if (event) asksIn(event, take); return true; } catch { return false; }
  };
  if (!read(body)) for (const line of body.split("\n")) if (line.startsWith("data:")) read(line.slice(5));
  return [...found.values()];
}

/** The tool results in a request an engine sends: all it carries, since an engine sends its history again each time. */
export function toolsAnswered(request: unknown): AnsweredTool[] {
  const found = new Map<string, AnsweredTool>(), body = record(request);
  for (const message of list(body?.messages)) {
    const one = record(message);
    if (one?.role === "tool" && text(one.tool_call_id) !== undefined) found.set(one.tool_call_id as string, { use: one.tool_call_id as string });
    for (const block of list(one?.content)) {
      const part = record(block), use = text(part?.tool_use_id);
      if (part?.type === "tool_result" && use !== undefined) found.set(use, { use, failed: part.is_error === true });
    }
  }
  for (const item of list(body?.input)) {
    const one = record(item), use = text(one?.call_id);
    if (one?.type === "function_call_output" && use !== undefined) found.set(use, { use });
  }
  return [...found.values()];
}
