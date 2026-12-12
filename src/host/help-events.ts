/**
 * What the host tells an organisation's own systems when something needs a person (INV-3000).
 *
 * An agent only declares why a person must step in — a routine run that ends blocked, failed,
 * unreported or asking for a person; an approval it waits on. The host decides the rest: which
 * of those is news, what the event says, and that the same thing failing again inside one failure
 * window is the same event. Most of it already lives in the exception list (exceptions.ts), whose
 * episodes are exactly that window: an episode opens once, counts its repeats, and closes when the
 * same thing works again or a person dismisses it. So an event is an episode opening or closing.
 * The few things that wait on a person without failing — an approval left past its time, a chain
 * of agents the bus stopped, a turn that gave up in a loop, a spend alert — are conditions the
 * host sees directly, and come out in the same shape.
 *
 * The payload is fixed host words and identifiers only: never a model's text, a tool's output, a
 * chat message or a secret. A routine's own reason for failing is the model's words, so it stays
 * on the page the link opens. The shape is versioned (`schemaVersion`) and written down twice —
 * the JSON Schema below and docs/127-help-webhooks.md — and a field is only ever added.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { ExceptionEntry } from "./exceptions.ts";
import { routineOfKey } from "./routine-ledger.ts";

export const HELP_EVENT_SCHEMA_VERSION = 1;

export const HELP_EVENT_KINDS = [
  "run.blocked", "run.unreported", "run.failed", "run.needs_human", "approval.waiting", "agent.stuck", "channel.down", "spend.alert",
] as const;
export type HelpEventKind = (typeof HELP_EVENT_KINDS)[number];
export type HelpEventType = HelpEventKind | `${HelpEventKind}.resolved` | "webhook.test";

/** How long an approval waits before it is news outside the installation: well inside its hour (approval-wait.ts). */
export const APPROVAL_WAIT_NOTICE_MS = 15 * 60_000;

/** Something that needs a person, as the host sees it: from an exception episode or a condition it watches. */
export interface HelpCondition {
  /** Spend alerts from before window tracking have only their original subject. */
  expires?: number;
  /** Stable for the whole failure window: the exception episode's id, or the condition's own. */
  key: string;
  kind: HelpEventKind;
  /** When the window opened. */
  since: string;
  agent?: string;
  routine?: string;
  approval?: string;
}

export interface HelpEvent {
  schemaVersion: typeof HELP_EVENT_SCHEMA_VERSION;
  /** The same for the same event however often it is delivered; an event and its resolution differ. */
  eventId: string;
  type: HelpEventType;
  occurredAt: string;
  /** The window's key, the same in an event and its resolution, so a receiver can pair them. */
  subject: string;
  agent?: { id: string; name: string };
  routine?: { slug: string };
  approval?: { id: string };
  /** On a resolution: it worked again, or a person saw it and dismissed it. */
  resolution?: "cleared" | "dismissed";
  summary: { en: string; zh: string };
  link: string;
}

/** The kind of event an exception episode is, or undefined when it is not one a person is asked about. */
export function exceptionHelpKind(entry: ExceptionEntry): HelpEventKind | undefined {
  if (entry.kind === "routine") {
    if (entry.help) return "run.needs_human";
    return entry.outcome === undefined || entry.skip !== undefined ? undefined : `run.${entry.outcome}`;
  }
  // A chat that missed one try is not news: `channel.down` is the outbox giving up on it (channelConditions).
  return undefined;
}

export function exceptionCondition(entry: ExceptionEntry): HelpCondition | undefined {
  const kind = exceptionHelpKind(entry);
  if (kind === undefined) return undefined;
  return { key: entry.id, kind, since: entry.firstAt, ...(entry.agent !== undefined ? { agent: entry.agent } : {}), ...(kind.startsWith("run.") ? { routine: routineOfKey(entry.subject).slug } : {}) };
}

/** The outbox chat key a webhook target is delivered under: `webhook:org`, or `webhook:<agent id>`. */
export const WEBHOOK_KEY_PREFIX = "webhook:";

/**
 * Chats the outbox gave up on (past its attempt limit, the "Needs you" line): one condition per chat, opened by its oldest
 * message still waiting. The chat's address never leaves: the key is a digest. A failing webhook is said in Needs you,
 * never sent to the webhook that is failing.
 */
export function channelConditions(problems: readonly { chatKey: string; at: string }[]): HelpCondition[] {
  const oldest = new Map<string, string>();
  for (const receipt of problems) {
    if (receipt.chatKey.startsWith(WEBHOOK_KEY_PREFIX)) continue;
    const seen = oldest.get(receipt.chatKey);
    if (seen === undefined || receipt.at < seen) oldest.set(receipt.chatKey, receipt.at);
  }
  return [...oldest].map(([chatKey, since]) => ({ key: `channel:${createHash("sha256").update(`${chatKey}\u0000${since}`).digest("hex").slice(0, 12)}`, kind: "channel.down" as const, since }));
}

const WORDS: Record<HelpEventKind, { en: string; zh: string; place: "inbox" | "system" }> = {
  "run.blocked": { en: "A routine run of {agent} ended blocked.", zh: "{agent} 的例行任务运行受阻。", place: "system" },
  "run.unreported": { en: "A routine run of {agent} ended without saying how it went.", zh: "{agent} 的例行任务运行结束时没有说明结果。", place: "system" },
  "run.failed": { en: "A routine run of {agent} failed.", zh: "{agent} 的例行任务运行失败。", place: "system" },
  "run.needs_human": { en: "A routine of {agent} needs a person to continue.", zh: "{agent} 的例行任务需要有人处理才能继续。", place: "inbox" },
  "approval.waiting": { en: "{agent} has been waiting for an approval for over 15 minutes.", zh: "{agent} 等待审批已超过 15 分钟。", place: "inbox" },
  "agent.stuck": { en: "{agent} stopped because it was going in circles.", zh: "{agent} 因反复兜圈子而停下。", place: "inbox" },
  "channel.down": { en: "A message to a chat could not be delivered.", zh: "有一条消息无法送达聊天。", place: "system" },
  "spend.alert": { en: "A spend alert was raised.", zh: "触发了一条花费提醒。", place: "inbox" },
};
const RESOLVED = { en: "Resolved: ", zh: "已结清：" };

/** One event for a condition opening, or its resolution; the id is a function of the window and the phase only. */
export function helpEvent(condition: HelpCondition, phase: "open" | { resolved: "cleared" | "dismissed" }, at: string, ctx: { nameOf: (agent: string) => string; origin?: string }): HelpEvent {
  const words = WORDS[condition.kind];
  const agent = condition.agent !== undefined ? { id: condition.agent, name: ctx.nameOf(condition.agent) } : undefined;
  const say = (text: string) => text.replace("{agent}", agent?.name ?? "An agent");
  const resolved = phase !== "open";
  const window = condition.kind === "spend.alert" ? condition.key + "\u0000" + condition.since : condition.key;
  return {
    schemaVersion: HELP_EVENT_SCHEMA_VERSION,
    eventId: `evt_${createHash("sha256").update(`${window}\u0000${resolved ? "resolved" : "open"}`).digest("hex").slice(0, 24)}`,
    type: resolved ? `${condition.kind}.resolved` : condition.kind,
    occurredAt: resolved ? at : condition.since,
    subject: condition.kind === "spend.alert" && condition.expires !== undefined ? condition.key + "@" + condition.since : condition.key,
    ...(agent !== undefined ? { agent } : {}),
    ...(condition.routine !== undefined ? { routine: { slug: condition.routine } } : {}),
    ...(condition.approval !== undefined ? { approval: { id: condition.approval } } : {}),
    ...(resolved ? { resolution: phase.resolved } : {}),
    summary: { en: (resolved ? RESOLVED.en : "") + say(words.en), zh: (resolved ? RESOLVED.zh : "") + say(words.zh) },
    link: `${(ctx.origin ?? "").replace(/\/+$/, "")}/?view=${words.place}`,
  };
}

/** The test event an Admin sends from Settings: the same headers and shape, a type no receiver acts on. */
export function testEvent(at: string, origin?: string): HelpEvent {
  return {
    schemaVersion: HELP_EVENT_SCHEMA_VERSION, eventId: `evt_test_${createHash("sha256").update(at).digest("hex").slice(0, 16)}`, type: "webhook.test", occurredAt: at, subject: "test",
    summary: { en: "A test event from Settings.", zh: "来自设置页的测试事件。" }, link: `${(origin ?? "").replace(/\/+$/, "")}/?view=settings`,
  };
}

/** `sha256=` and the hex HMAC of `<timestamp>.<body>`: the timestamp is signed so an old request cannot be replayed as new. */
export function signHelpEvent(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/** What a receiver does with the three headers; exported so the docs' example and the tests are the same code. */
export function verifyHelpEvent(secret: string, timestamp: string, body: string, signature: string): boolean {
  const expected = Buffer.from(signHelpEvent(secret, timestamp, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const STRING = { type: "string", minLength: 1 } as const;

/** The payload as JSON Schema (draft 2020-12), for a receiver to validate against; docs/127 prints it. */
export const HELP_EVENT_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "lumenbox-help-event-v1",
  type: "object",
  additionalProperties: false,
  required: ["schemaVersion", "eventId", "type", "occurredAt", "subject", "summary", "link"],
  properties: {
    schemaVersion: { const: HELP_EVENT_SCHEMA_VERSION },
    eventId: { type: "string", pattern: "^evt_[a-z0-9_]+$" },
    type: { enum: [...HELP_EVENT_KINDS, ...HELP_EVENT_KINDS.map(kind => `${kind}.resolved`), "webhook.test"] },
    occurredAt: { type: "string", format: "date-time" },
    subject: STRING,
    agent: { type: "object", additionalProperties: false, required: ["id", "name"], properties: { id: STRING, name: STRING } },
    routine: { type: "object", additionalProperties: false, required: ["slug"], properties: { slug: STRING } },
    approval: { type: "object", additionalProperties: false, required: ["id"], properties: { id: STRING } },
    resolution: { enum: ["cleared", "dismissed"] },
    summary: { type: "object", additionalProperties: false, required: ["en", "zh"], properties: { en: STRING, zh: STRING } },
    link: { type: "string" },
  },
} as const;

/** A small check of a value against the schema above, for the tests and a receiver without a validator: the problems, none when it fits. */
export function helpEventProblems(value: unknown): string[] {
  const schema = HELP_EVENT_JSON_SCHEMA;
  if (typeof value !== "object" || value === null) return ["not an object"];
  const record = value as Record<string, unknown>;
  const problems = schema.required.filter(key => record[key] === undefined).map(key => `missing ${key}`);
  for (const key of Object.keys(record)) if (!(key in schema.properties)) problems.push(`unknown field ${key}`);
  if (record.schemaVersion !== HELP_EVENT_SCHEMA_VERSION) problems.push("schemaVersion");
  if (typeof record.eventId !== "string" || !/^evt_[a-z0-9_]+$/.test(record.eventId)) problems.push("eventId");
  if (!(schema.properties.type.enum as readonly unknown[]).includes(record.type)) problems.push("type");
  if (typeof record.occurredAt !== "string" || Number.isNaN(Date.parse(record.occurredAt))) problems.push("occurredAt");
  const summary = record.summary as Record<string, unknown> | undefined;
  if (typeof summary?.en !== "string" || typeof summary.zh !== "string" || Object.keys(summary).length !== 2) problems.push("summary");
  for (const key of ["agent", "routine", "approval"] as const) {
    const inner = record[key];
    if (inner === undefined) continue;
    const allowed = Object.keys(schema.properties[key].properties);
    if (typeof inner !== "object" || inner === null || Object.keys(inner).some(field => !allowed.includes(field))) problems.push(key);
  }
  return problems;
}
