import { AsyncLocalStorage } from "node:async_hooks";
import { redactText } from "./secret-redaction.ts";

// One admitted message, one local turn. No file, headers, URLs, raw errors or reasoning blocks.
const lifetime = 10 * 60_000;
const maxCalls = 32;
type Part = { text: string; truncated: boolean };
type View = { assembled?: Part; wire?: Part; response?: Part; status?: number; failed?: true };
type Slot = { reader: string; until: number; view: View };
type Message = { id: string; fromId: string; principalId?: string };

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map(block => block?.type === "text" && typeof block.text === "string" ? block.text : "[…]").join("\n");
}

function bounded(value: string): Part {
  const text = redactText(value);
  return { text: text.slice(0, 32_768), truncated: text.length > 32_768 };
}

function project(body: unknown): Part {
  const request = body as Record<string, unknown>;
  const messages = Array.isArray(request.messages) ? request.messages : [];
  const tools = Array.isArray(request.tools) ? request.tools : [];
  return bounded(JSON.stringify({
    model: typeof request.model === "string" ? request.model : undefined,
    max_tokens: typeof request.max_tokens === "number" ? request.max_tokens : undefined,
    system: textOf(request.system),
    tools: tools.map(item => item?.function?.name ?? item?.name).filter(name => typeof name === "string"),
    messages: messages.map(item => ({
      role: item?.role, text: item?.role === "tool" ? "[…]" : textOf(item?.content),
    })),
  }, null, 2));
}

type Probe = (endpoint: string, body: unknown) => void;
const current = new AsyncLocalStorage<{ view?: View; probe?: Probe }>();
function observe(view: View, update: () => void) {
  try { update(); } catch { view.failed = true; }
}
export function inspectParameters(value: unknown) {
  const view = current.getStore()?.view;
  if (view) observe(view, () => { view.assembled = project(value); });
}

export const modelFetch: typeof fetch = (input, init) => {
  const { view, probe } = current.getStore() ?? {};
  if (probe) probe(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init?.body);
  if (!view) return fetch(input, init);
  const body = init?.body;
  if (typeof body === "string") observe(view, () => {
    if (body.length <= 2_000_000) view.wire = project(JSON.parse(body));
    else view.wire = { text: "", truncated: true };
  });
  return fetch(input, init).then(response => { view.status = response.status; return response; });
};

export function captureStream<T>(view: View | undefined, stream: () => T, probe?: Probe): T {
  return view || probe ? current.run({ view, probe }, stream) : stream();
}

export function captureReply(view: View | undefined, blocks: unknown) {
  if (view) observe(view, () => { view.response = bounded(textOf(blocks)); });
}

export class ModelCaptures {
  private readonly pending = new Map<string, number>();
  // Reasons are bounded, volatile and visible only to the same principal.
  private readonly requested = new Map<string, { reader: string; until: number }>();
  private readonly slots = new Map<string, Slot>();
  constructor(private readonly now = Date.now) {}

  arm(agent: string, conversation: string, principal: string | undefined, message: string) {
    const key = JSON.stringify([agent, conversation, principal, message]);
    if (this.pending.size >= 64) this.pending.delete(this.pending.keys().next().value!);
    this.pending.set(key, this.now() + lifetime);
  }

  take(agent: string, conversation: string, inbound: readonly Message[]) {
    const first = inbound[0];
    if (!first) return;
    const key = JSON.stringify([agent, conversation, first.principalId, first.id]);
    const until = this.pending.get(key);
    this.pending.delete(key);
    if (!until || inbound.length !== 1 || first.fromId !== "user") return;
    return (id: string) => {
      this.requested.set(id, { reader: first.principalId ?? "", until });
      if (this.requested.size > 256) this.requested.delete(this.requested.keys().next().value!);
      if (this.now() >= until) return;
      const view: View = {};
      if (this.slots.size >= maxCalls) this.slots.delete(this.slots.keys().next().value!);
      this.slots.set(id, { reader: first.principalId ?? "", until, view });
      setTimeout(() => this.slots.delete(id), Math.max(1, until - this.now())).unref();
      return view;
    };
  }

  reason(id: string, principal?: string) {
    const item = this.requested.get(id);
    if (!item || item.reader !== (principal ?? "")) return;
    if (item.until <= this.now()) return "expired";
    if (!this.slots.has(id)) return "evicted";
    return;
  }

  read(id: string, principal?: string) {
    const slot = this.slots.get(id);
    if (slot && slot.reader === (principal ?? "") && slot.until > this.now()) return slot.view;
    return undefined;
  }
}
