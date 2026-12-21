/**
 * The OpenAI-compatible wire, presented as the client the turn engine already speaks.
 *
 * Half the vendors worth supporting implement the Anthropic Messages API and half
 * implement OpenAI chat completions; the turn engine speaks Anthropic. Rather than
 * teach four hundred lines of turn logic a second dialect, this file translates at the
 * edge: requests go out as chat completions, responses come back shaped as
 * `Anthropic.Message`, and the stream object honours exactly the surface the engine
 * uses — `on("streamEvent")`, `on("text")`, `finalMessage()` — nothing more. The cast
 * to `Anthropic` at the call site is load-bearing and deliberate: the alternative is a
 * structural type threaded through every signature for the benefit of no reader.
 *
 * What does not survive translation, by design rather than accident:
 *   - `thinking` and `output_config.effort` are never sent — providers on this wire
 *     have those capability flags off, so the engine never asks.
 *   - Explicit Anthropic prompt caching: `cache_control` fields are dropped; the wire has
 *     no equivalent and the flag is off. OpenAI's *automatic* cached token usage, when
 *     reported, is measured separately below.
 *   - Images inside tool results: chat completions tool messages carry text only, so
 *     screenshots ride in a user message appended immediately after — the same
 *     information, one position later. Vendors that cannot see images have vision
 *     off and never receive any.
 */

import { modelFetch } from "./model-capture.ts";
import type Anthropic from "@anthropic-ai/sdk";
import type { UsageMetering } from "./usage.ts";

interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | OpenAIContentPart[] | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

interface OpenAIContentPart {
  type: "text" | "image_url";
  text?: string;
  image_url?: { url: string };
}

interface OpenAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface OpenAIRequest {
  model: string;
  max_tokens?: number;
  max_completion_tokens?: number;
  reasoning_effort?: "none";
  messages: OpenAIMessage[];
  tools?: { type: "function"; function: object }[];
  tool_choice?: "auto" | "none" | "required" | { type: "function"; function: { name: string } };
  stream?: boolean;
  stream_options?: { include_usage: boolean };
}

/** The subset of Anthropic request params the engine actually sends. */
type CreateParams = Anthropic.MessageCreateParamsNonStreaming;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b: { type?: string }) => b?.type === "text")
    .map((b: { text?: string }) => String(b.text ?? ""))
    .join("\n");
}

function imagePartsOf(content: unknown): OpenAIContentPart[] {
  if (!Array.isArray(content)) return [];
  const parts: OpenAIContentPart[] = [];
  for (const block of content as {
    type?: string;
    source?: { type?: string; media_type?: string; data?: string };
  }[]) {
    if (block?.type === "image" && block.source?.type === "base64") {
      parts.push({
        type: "image_url",
        image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` },
      });
    }
  }
  return parts;
}

/**
 * Anthropic's `tool_choice` in chat-completions words. `any` is "required", a named tool is a
 * function reference; `auto` and `none` are the same word on both wires. Dropped silently
 * before docs/31 — which is why nothing could force a tool call on this wire.
 */
function toolChoiceOf(choice: CreateParams["tool_choice"]): Pick<OpenAIRequest, "tool_choice"> {
  if (choice === undefined) return {};
  switch (choice.type) {
    case "any":
      return { tool_choice: "required" };
    case "tool":
      return { tool_choice: { type: "function", function: { name: choice.name } } };
    case "none":
      return { tool_choice: "none" };
    default:
      return { tool_choice: "auto" };
  }
}

/** Anthropic-shaped request → chat completions body. Exported for its tests. */
export function toOpenAIRequest(params: CreateParams, officialOpenAI = false, nonStrict = false): OpenAIRequest {
  const out: OpenAIMessage[] = [];

  const system =
    typeof params.system === "string" ? params.system : textOf(params.system ?? []);
  if (system.trim() !== "") out.push({ role: "system", content: system });

  for (const message of params.messages) {
    if (typeof message.content === "string") {
      out.push({ role: message.role, content: message.content });
      continue;
    }

    if (message.role === "assistant") {
      const text = textOf(message.content);
      const calls: OpenAIToolCall[] = [];
      for (const block of message.content) {
        if (block.type === "tool_use") {
          calls.push({
            id: block.id,
            type: "function",
            function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
          });
        }
      }
      out.push({
        role: "assistant",
        content: text === "" ? null : text,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
      continue;
    }

    // A user message: tool results become `tool` messages, in order; everything else
    // (prose, images) follows as one user message so nothing is dropped.
    const trailing: OpenAIContentPart[] = [];
    for (const block of message.content) {
      if (block.type === "tool_result") {
        out.push({
          role: "tool",
          tool_call_id: block.tool_use_id,
          content:
            textOf(block.content) +
            (block.is_error ? "\n[This tool call failed.]" : ""),
        });
        const images = imagePartsOf(block.content);
        if (images.length > 0) {
          trailing.push(
            { type: "text", text: "Result of the tool call above, as an image:" },
            ...images
          );
        }
      } else if (block.type === "text") {
        trailing.push({ type: "text", text: block.text });
      } else if (block.type === "image") {
        trailing.push(...imagePartsOf([block]));
      }
    }
    if (trailing.length > 0) {
      const onlyText = trailing.every(part => part.type === "text");
      out.push({
        role: "user",
        content: onlyText
          ? trailing.map(part => part.text ?? "").join("\n")
          : trailing,
      });
    }
  }

  return {
    model: params.model,
    ...(officialOpenAI && /^(?:gpt-[56]|o[134])(?:[.-]|$)/.test(params.model)
      ? { max_completion_tokens: params.max_tokens }
      : { max_tokens: params.max_tokens }),
    messages: out,
    ...toolChoiceOf(params.tool_choice),
    ...(params.tools !== undefined && params.tools.length > 0
      ? {
          ...(officialOpenAI && /^gpt-6(?:[.-]|$)/.test(params.model) ? { reasoning_effort: "none" as const } : {}),
          tools: params.tools.map(tool => ({
            type: "function" as const,
            function: {
              name: (tool as Anthropic.Tool).name,
              description: (tool as Anthropic.Tool).description,
              ...(nonStrict ? { strict: false } : {}),
              parameters: (tool as Anthropic.Tool).input_schema,
            },
          })),
        }
      : {}),
  };
}

interface OpenAIChoiceMessage {
  content?: string | null;
  tool_calls?: OpenAIToolCall[];
}

/** OpenAI Chat Completions usage, not the differently shaped Responses API usage. */
interface OpenAIUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

/**
 * OpenAI documents prompt_tokens_details.cached_tokens as tokens *inside*
 * prompt_tokens (https://developers.openai.com/api/docs/guides/prompt-caching).
 * Do not apply that rule to arbitrary "compatible" endpoints: their fields,
 * inclusion relation and write charges are not guaranteed to match.
 */
function wireUsage(usage: OpenAIUsage | null | undefined, officialOpenAI: boolean): Anthropic.Usage {
  const valid = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
  const prompt = usage?.prompt_tokens, output = usage?.completion_tokens;
  const cached = usage?.prompt_tokens_details?.cached_tokens;
  let metering: UsageMetering;
  if (!usage || prompt === undefined || output === undefined) metering = "missing";
  else if (!valid(prompt) || !valid(output) || (cached !== undefined && (!valid(cached) || cached > prompt)))
    metering = "invalid";
  else if (!officialOpenAI || cached === undefined) metering = "cache_unknown";
  else metering = "complete";

  return {
    input_tokens: valid(prompt) ? (metering === "complete" ? prompt - (cached ?? 0) : prompt) : 0,
    output_tokens: valid(output) ? output : 0,
    cache_read_input_tokens: metering === "complete" ? cached! : null,
    cache_creation_input_tokens: metering === "complete" ? 0 : null,
    metering,
  } as unknown as Anthropic.Usage;
}

/** Chat completion response → Anthropic.Message. Exported for its tests. */
export function fromOpenAIResponse(body: {
  id?: string;
  model?: string;
  choices?: { message?: OpenAIChoiceMessage; finish_reason?: string }[];
  usage?: OpenAIUsage | null;
}, options: { officialOpenAI?: boolean } = {}): Anthropic.Message {
  const choice = body.choices?.[0];
  const content: Anthropic.ContentBlock[] = [];
  const text = choice?.message?.content;
  if (typeof text === "string" && text !== "") {
    content.push({ type: "text", text, citations: null } as Anthropic.TextBlock);
  }
  for (const call of choice?.message?.tool_calls ?? []) {
    if (typeof call?.function?.name !== "string" || !call.function.name.trim()) {
      throw Object.assign(new Error("Missing tool name in chat completion."), { code: "wire_protocol_error" });
    }
    let input: unknown = {};
    try {
      input = call.function.arguments === "" ? {} : JSON.parse(call.function.arguments);
    } catch {
      // Malformed arguments are the model's failure, surfaced as an empty call the
      // tool will reject with a readable message rather than a crash here.
      input = {};
    }
    content.push({
      type: "tool_use",
      id: call.id,
      name: call.function.name,
      input,
    } as Anthropic.ToolUseBlock);
  }

  const finish = choice?.finish_reason ?? "stop";
  const stop_reason: Anthropic.Message["stop_reason"] =
    finish === "tool_calls" ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn";

  return {
    id: body.id ?? "openai-wire",
    type: "message",
    role: "assistant",
    model: body.model ?? "",
    content,
    stop_reason,
    stop_sequence: null,
    usage: wireUsage(body.usage, options.officialOpenAI === true),
  } as Anthropic.Message;
}

/** What a streamed response accumulates before it becomes a Message. */
interface StreamTally {
  id: string;
  model: string;
  text: string;
  calls: Map<number, { id: string; name: string; args: string }>;
  finish: string;
  usage?: OpenAIUsage;
}

/**
 * The stream shim: the three members the engine uses, over SSE chat completions.
 *
 * Every delta — text or tool-call fragment — fires a `streamEvent`, because that is
 * the engine's first-token deadline signal; only text deltas fire `text`, because that
 * is what reaches the person watching.
 */
class OpenAIWireStream {
  private textHandlers: ((delta: string) => void)[] = [];
  private eventHandlers: ((event: { type: string; delta?: unknown; content_block?: unknown }) => void)[] = [];
  private readonly done: Promise<Anthropic.Message>;

  constructor(
    baseUrl: string,
    key: string | undefined,
    params: OpenAIRequest,
    signal?: AbortSignal,
    officialOpenAI = false,
    headers: Record<string, string> = {}
  ) {
    this.done = this.run(baseUrl, key, params, signal, officialOpenAI, headers);
    // A rejection that lands before finalMessage() is awaited must not be an unhandled
    // rejection; finalMessage() re-observes it.
    this.done.catch(() => {});
  }

  on(event: "streamEvent" | "text", handler: (payload: never) => void): this {
    if (event === "text") this.textHandlers.push(handler as (delta: string) => void);
    else this.eventHandlers.push(handler as (event: { type: string; delta?: unknown; content_block?: unknown }) => void);
    return this;
  }

  finalMessage(): Promise<Anthropic.Message> {
    return this.done;
  }

  private async run(
    baseUrl: string,
    key: string | undefined,
    params: OpenAIRequest,
    signal?: AbortSignal,
    officialOpenAI = false,
    headers: Record<string, string> = {}
  ): Promise<Anthropic.Message> {
    const request = {
      ...params,
      stream: true,
      stream_options: { include_usage: true },
    };
    const response = await modelFetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(request),
      ...(signal ? { signal } : {}),
    });

    if (!response.ok || response.body === null) {
      // The vendor's own words, status included: "invalid api key" from the horse's
      // mouth beats any paraphrase, and overflow classification reads this text.
      const detail = await response.text().catch(() => "");
      throw new OpenAIWireError(response.status, detail);
    }

    const tally: StreamTally = {
      id: "openai-wire",
      model: params.model,
      text: "",
      calls: new Map(),
      finish: "stop",
    };

    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "" || payload === "[DONE]") continue;
          this.absorb(tally, payload);
        }
      }
    }

    return fromOpenAIResponse({
      id: tally.id,
      model: tally.model,
      choices: [
        {
          message: {
            content: tally.text === "" ? null : tally.text,
            tool_calls: [...tally.calls.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([, call]) => ({
                id: call.id,
                type: "function" as const,
                function: { name: call.name, arguments: call.args },
              })),
          },
          finish_reason: tally.finish,
        },
      ],
      ...(tally.usage !== undefined ? { usage: tally.usage } : {}),
    }, { officialOpenAI });
  }

  private absorb(tally: StreamTally, payload: string): void {
    let parsed: {
      id?: string;
      model?: string;
      choices?: {
        delta?: { content?: string | null; tool_calls?: Partial<OpenAIToolCall & { index: number; function: { name?: string; arguments?: string } }>[] };
        finish_reason?: string | null;
      }[];
      usage?: OpenAIUsage | null;
    };
    try {
      parsed = JSON.parse(payload);
    } catch {
      return; // A torn frame; the next one is whole.
    }
    if (parsed.id) tally.id = parsed.id;
    if (parsed.model) tally.model = parsed.model;
    if (parsed.usage) tally.usage = parsed.usage;
    const choice = parsed.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) tally.finish = choice.finish_reason;

    const delta = choice.delta;
    if (!delta) return;
    if (typeof delta.content === "string" && delta.content !== "") {
      tally.text += delta.content;
      for (const handler of this.eventHandlers) handler({ type: "content_block_delta", delta: { type: "text_delta", text: delta.content } });
      for (const handler of this.textHandlers) handler(delta.content);
    }
    for (const fragment of delta.tool_calls ?? []) {
      const index = fragment.index ?? 0;
      const call = tally.calls.get(index) ?? { id: "", name: "", args: "" };
      if (fragment.id) call.id = fragment.id;
      if (fragment.function?.name) call.name += fragment.function.name;
      if (fragment.function?.arguments) call.args += fragment.function.arguments;
      tally.calls.set(index, call);
      // Progress for the first-token deadline: a round that is entirely tool calls
      // must not read as a stall.
      if (fragment.function?.arguments) for (const handler of this.eventHandlers) handler({ type: "content_block_delta", delta: { type: "input_json_delta", partial_json: fragment.function.arguments } });
      else if (fragment.function?.name) for (const handler of this.eventHandlers) handler({ type: "content_block_start", content_block: { type: "tool_use", name: fragment.function.name } });
    }
  }
}

export class OpenAIWireError extends Error {
  readonly parameterError: boolean;
  readonly error?: { code: unknown; type: unknown };

  constructor(readonly status: number, detail: string) {
    super(`${status} ${detail.slice(0, 2000)}`);
    this.parameterError = false;
    if (status >= 400 && status < 500) {
      try {
        const error = JSON.parse(detail)?.error;
        this.error = { code: error?.code, type: error?.type };
        this.parameterError = Boolean(error?.param) || error?.code === "unsupported_parameter";
      } catch { /* Non-JSON gateway errors have no parameter metadata. */ }
    }
  }
}

/**
 * The client. Presents `{ messages: { create, stream } }`, which is the entire
 * surface the engine, the summariser, the extractor and the connection test use.
 */
export class OpenAIWireClient {
  readonly messages: {
    // `headers` are the caller's own (provider.ts adds the User-Agent and a session id, INV-2325); the content type and key stay ours.
    create: (params: CreateParams, options?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Anthropic.Message>;
    stream: (params: CreateParams, options?: { signal?: AbortSignal; headers?: Record<string, string> }) => OpenAIWireStream;
  };

  constructor(options: { baseURL: string; key?: string; nonStrictModel?: string; auth?: "bearer" | "x-api-key" }) {
    const { baseURL } = options;
    const key = options.auth === "x-api-key" ? undefined : options.key;
    const headers = (extra?: Record<string, string>) => options.auth === "x-api-key" && options.key
      ? { ...extra, "x-api-key": options.key } : extra;
    const officialOpenAI = new URL(baseURL).hostname === "api.openai.com";
    const request = (p: CreateParams) => toOpenAIRequest(p, officialOpenAI, options.nonStrictModel === p.model);
    this.messages = {
      create: async (params, createOptions) => {
        const response = await fetch(`${baseURL.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: {
            ...headers(createOptions?.headers),
            "content-type": "application/json",
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
          signal: createOptions?.signal,
          body: JSON.stringify(request(params)),
        });
        if (!response.ok) {
          const detail = await response.text().catch(() => "");
          throw new OpenAIWireError(response.status, detail);
        }
        return fromOpenAIResponse(
          (await response.json()) as Parameters<typeof fromOpenAIResponse>[0],
          { officialOpenAI }
        );
      },
      stream: (params, streamOptions) =>
        new OpenAIWireStream(baseURL, key, request(params), streamOptions?.signal, officialOpenAI, headers(streamOptions?.headers)),
    };
  }
}
