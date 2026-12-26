import { createHash } from "node:crypto";
import { difference, messageSketch, type MessageDifference, type WireMessage } from "./cache-message.ts";
import { toolsFingerprintOf } from "./tool-fingerprint.ts";

// Compare client-side fields, never infer token counts, rendering order or a provider cache miss.
type Change = "system" | "toolSet" | "toolOrder" | "toolDefinition" | "keyOrder" | "choice" | "history" | "append" | "tailRemoved" | "contextChanged";
export type PrefixReport = { state: "unavailable" | "first" | "route" } | {
  state: "compared"; sameTurn: boolean; gapMs: number; changes: Change[];
  message?: MessageDifference;
  annotationAt?: number;
  systemBlock?: number;
  commonTools: number; common: number; before: number; after: number; added: number; removed: number;
};
type Scope = { agentId: string; conversation: string; turnId: string; provider: string; model: string };
type Body = {
  model?: string; system?: unknown; messages?: WireMessage[]; tool_choice?: unknown;
  tools?: { name?: string; function?: { name?: string } }[];
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("base64");
function sketch(scope: Scope, endpoint: string, raw: string) {
  if (raw.length > 2_000_000) return;
  const body = JSON.parse(raw) as Body;
  const { messages, tools = [] } = body;
  if (!Array.isArray(messages) || messages.length > 1024 || !Array.isArray(tools) || tools.length > 256) return;
  let head = 0;
  while (messages[head]?.role === "system" || messages[head]?.role === "developer") head++;
  const names = tools.map(t => t.function?.name ?? t.name);
  if (names.some(n => typeof n !== "string") || new Set(names).size !== names.length) return;
  const chat = messages.slice(head);
  const budget = { left: 1024 };
  const system = Array.isArray(body.system) ? body.system : body.system === undefined ? [] : [body.system];
  const blocks = [...system, ...messages.slice(0, head)];
  return {
    route: hash([scope.provider, scope.model, endpoint, body.model]), turn: scope.turnId,
    systemBlocks: blocks.slice(0, 128).map(hash),
    system: hash([body.system, messages.slice(0, head)]), choice: hash([body.tool_choice]),
    messages: chat.map(m => messageSketch(m, hash, budget)), names: names.map(hash),
    definitions: tools.map((tool, i) => hash(toolsFingerprintOf([{ name: names[i]!, tool }]))),
    ordered: tools.map(hash),
  };
}
type Sketch = NonNullable<ReturnType<typeof sketch>>;
function compare(a: Sketch, b: Sketch, gapMs: number): PrefixReport {
  if (a.route !== b.route) return { state: "route" };
  const changes: Change[] = [];
  let systemBlock: number | undefined;
  if (a.system !== b.system) {
    changes.push("system");
    for (let i = 0; i < Math.max(a.systemBlocks.length, b.systemBlocks.length); i++) {
      if (a.systemBlocks[i] !== b.systemBlocks[i]) { systemBlock = i + 1; break; }
    }
  }
  const old = new Map(a.names.map((name, i) => [name, i]));
  const shared = b.names.flatMap((name, j) => {
    const i = old.get(name);
    return i === undefined ? [] : [{ i, j }];
  });
  const added = b.names.length - shared.length, removed = a.names.length - shared.length;
  if (added || removed) changes.push("toolSet");
  if (shared.some(({ i }, n) => n > 0 && i < shared[n - 1]!.i)) changes.push("toolOrder");
  if (shared.some(({ i, j }) => a.definitions[i] !== b.definitions[j])) changes.push("toolDefinition");
  if (shared.some(({ i, j }) => a.definitions[i] === b.definitions[j] && a.ordered[i] !== b.ordered[j])) changes.push("keyOrder");
  if (a.choice !== b.choice) changes.push("choice");
  const before = a.messages.length, after = b.messages.length;
  let common = 0;
  let annotationAt: number | undefined;
  while (common < before && a.messages[common]!.normalized === b.messages[common]?.normalized) {
    if (a.messages[common]!.raw !== b.messages[common]!.raw) annotationAt ??= common + 1;
    common++;
  }
  let commonTools = 0;
  while (commonTools < a.ordered.length && a.ordered[commonTools] === b.ordered[commonTools]) commonTools++;
  if (common < before) {
    changes.push("history");
    const prior = a.messages[common]!, current = b.messages[common];
    if (current && prior.withoutTail === current.normalized) changes.push("tailRemoved");
    if (prior.outside && prior.outside === current?.outside) changes.push("contextChanged");
  } else if (after > before) changes.push("append");
  return { state: "compared", sameTurn: a.turn === b.turn, gapMs, changes, commonTools, common, before, after, added, removed,
    ...(systemBlock !== undefined ? { systemBlock } : {}),
    ...(annotationAt !== undefined ? { annotationAt } : {}),
    ...(common < before ? { message: difference(common + 1, a.messages[common]!, b.messages[common]) } : {}) };
}

// One bounded, process-local baseline per conversation. A slow completion cannot roll it back.
// Only the report (counts and categories) can reach the feed. No URL, names, content or digests.
export class PrefixHistory {
  private previous = new Map<string, { seq: number; at: number; data?: Sketch }>();
  private sequence = 0;
  start(scope: Scope) {
    const key = JSON.stringify([scope.agentId, scope.conversation]);
    let seq = 0, data: Sketch | undefined, report: PrefixReport | undefined;
    return {
      observe: (endpoint: string, body: unknown) => {
        seq = ++this.sequence;
        report = { state: "unavailable" };
        data = undefined;
        try {
          if (typeof body !== "string") return;
          data = sketch(scope, endpoint, body);
          if (!data) return;
          const last = this.previous.get(key);
          report = last?.data ? compare(last.data, data, Math.max(0, Date.now() - last.at)) : { state: "first" };
        } catch { /* Observation cannot veto a request. */ }
      },
      complete: () => {
        if (!seq) this.previous.delete(key);
        else if ((this.previous.get(key)?.seq ?? 0) < seq) {
          this.previous.delete(key);
          this.previous.set(key, { seq, at: Date.now(), data });
          if (this.previous.size > 64) this.previous.delete(this.previous.keys().next().value!);
        }
        return report;
      },
    };
  }
}
