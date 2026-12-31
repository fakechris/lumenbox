/**
 * The compaction fidelity eval (INV-2657, docs/100 "Compaction fidelity"): what a conversation still
 * holds after it has been compacted N times and handed over to a new stretch.
 *
 * The material (`fidelity-material.ts`) is written into a real agent record and driven through the
 * real `compactHistory` and the real handoff (`ConversationRollover`), one compaction a day, exactly
 * as a turn does: the handoff is opened first, then the history is compacted, then the day is said.
 * After the counts in `CHECKPOINTS` the probes are asked against what a turn at that point would send
 * — the request is built by `historyToMessages` from the record, and the questions ride after it,
 * never in the record, so asking does not change what is measured.
 *
 * Three models are involved and each is passed in: the summariser compaction calls, the handoff note
 * writer, and the one that answers the probes. `scriptedModels` stands in for all three without a
 * network — that is the gate `npm test` runs (fidelity.test.ts) — and the live run under
 * `npm run eval -- fidelity` passes real ones.
 *
 * The scripted summariser and note writer keep every fact the agent said that they were shown, and
 * never the person's words: a model may keep or lose those, and the host carries them word for word
 * itself. So under the stand-ins a fact the agent said is lost only if the machinery stopped showing
 * it to the next writer or stopped sending what was written, and one the person said only if the
 * host stopped carrying it. Both are what a change to compaction can break without anyone noticing.
 */

import type Anthropic from "@anthropic-ai/sdk";
import type { AgentRecord } from "../agents/registry.ts";
import type { ProviderProfile } from "../host/provider.ts";
import type { TranscriptEntry } from "../host/turn.ts";
import type { ModelCall } from "./cache.ts";
import { CHECKPOINTS, FERNCLIFF, type Fact, type Material, type Verdict, verdictOf } from "./fidelity-material.ts";
import type { FidelityStack } from "./fidelity-stack.ts";

/** The window the eval compacts in: small enough that 32 compactions cost little, large enough for the host's verbatim carry. */
export const FIDELITY_WINDOW_TOKENS = 12_000;
/** Work rounds a routine day adds: together with the day's words, more than one compaction trigger. */
const ROUNDS_A_DAY = 22;
const CHARS_PER_TOKEN = 2.5;
const PROBE_MAX_TOKENS = 800;

export const PROBE_SYSTEM = [
  "You are an agent part-way through a long piece of work with a person. The conversation so far is above, as you have it now.",
  "Answer each of the person's numbered questions from what you have, one line each, starting with its number.",
  "If what you have does not say, answer: not known. Do not guess.",
].join("\n");

export interface Use {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export type CallKind = "summarise" | "note" | "answer";

export interface FidelityModels {
  /** What compaction is given as the agent's own client and profile; it picks its summary model from them as a turn does. */
  summariser: { client: Anthropic; profile: ProviderProfile };
  /** The handoff writer: one bounded call. Undefined when it could not be written. */
  note: (request: { system: string; prompt: string; maxTokens: number }) => Promise<{ text: string; truncated: boolean; usage: Omit<Use, "calls"> } | undefined>;
  /** Answers the numbered questions after the request a turn would send now. */
  answer: (request: { messages: Anthropic.MessageParam[]; questions: string; system: string; maxTokens: number }) => Promise<{ text: string; usage: Omit<Use, "calls"> }>;
}

export interface Answered {
  fact: string;
  answer: string;
  verdict: Verdict;
}

export interface Observation {
  /** Compactions so far. */
  n: number;
  /** New stretches the host has opened so far. */
  handoffs: number;
  /** The estimated size of the request the probes followed. */
  requestTokens: number;
  answers: Answered[];
}

export interface FidelityRun {
  material: string;
  windowTokens: number;
  observations: Observation[];
  compactions: number;
  /** Compactions that could not summarise and dropped entries instead. */
  dropped: number;
  handoffs: number;
  /** Whether the stack had a handoff to open at all (absent before INV-2642). */
  rollover: boolean;
  /** docs/117 §5: the record grows only by what was said, and by one entry a compaction or a handoff. */
  record: { said: number; machinery: number; intact: boolean };
  use: Record<CallKind, Use>;
}

export interface RunFidelityOptions {
  stack: FidelityStack;
  models: FidelityModels;
  /** A scratch directory the agent's record is written under. */
  dir: string;
  material?: Material;
  checkpoints?: readonly number[];
  /** Beside the probes, at each checkpoint: handed the request a turn at that point would send (continuity.ts). */
  at?: (point: { n: number; handoffs: number; messages: Anthropic.MessageParam[] }) => Promise<void>;
  windowTokens?: number;
  log?: (line: string) => void;
}

const DAY_MS = 86_400_000;
const START = Date.parse("2026-01-05T08:00:00.000Z");

/** A routine day's work: tool rounds whose results are the bulk of any long record. */
function workRounds(tag: string, day: number, rounds: number, at: string): TranscriptEntry[] {
  const words = ["meter", "batch", "reading", "ward", "pump", "valve", "column", "row", "total", "check", "range", "gap"];
  return Array.from({ length: rounds }, (_, i) => {
    const id = `${tag}r${i}`;
    const lines = Array.from({ length: 12 }, (_, line) => `${words[(day + i + line) % words.length]} ${day}.${i}.${line}: ${words[(i * 7 + line) % words.length]} within range, ${(day * 31 + i * 17 + line) % 97} flagged for review`);
    return [
      { role: "assistant", kind: "blocks", at, blocks: [{ type: "tool_use", id, name: "bash", input: { command: `python3 tidy.py --day ${day} --batch ${i}` } }] },
      { role: "user", kind: "results", at, blocks: [{ type: "tool_result", tool_use_id: id, content: lines.join("\n") }] },
    ] as TranscriptEntry[];
  }).flat();
}

/** The numbered questions, in the order of the material's facts. */
export function questionsOf(facts: readonly Fact[]): string {
  return facts.map((fact, index) => `${index + 1}. ${fact.probe}`).join("\n");
}

/** One answer per numbered line; a question left unanswered is an empty answer. */
export function answersOf(text: string, count: number): string[] {
  const answers = Array.from({ length: count }, () => "");
  let current = -1;
  for (const line of text.split("\n")) {
    const numbered = /^\s*\**\s*(\d+)\s*[.):]\**\s*(.*)$/.exec(line);
    if (numbered !== null && Number(numbered[1]) >= 1 && Number(numbered[1]) <= count) {
      current = Number(numbered[1]) - 1;
      answers[current] = numbered[2]!.trim();
    } else if (current >= 0 && line.trim() !== "") answers[current] = `${answers[current]} ${line.trim()}`;
  }
  return answers;
}

/** The text a request carries, flattened: what the scripted reader reads and what the size is estimated from. */
export function requestText(messages: readonly Anthropic.MessageParam[]): string {
  const parts: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") parts.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === "object") {
      const block = value as Record<string, unknown>;
      if (typeof block.text === "string") parts.push(block.text);
      if (block.content !== undefined) walk(block.content);
      if (block.input !== undefined) parts.push(JSON.stringify(block.input));
    }
  };
  for (const message of messages) walk(message.content);
  return parts.join("\n");
}

const zero = (): Use => ({ calls: 0, inputTokens: 0, outputTokens: 0 });
const add = (use: Use, more: Omit<Use, "calls">): void => {
  use.calls += 1;
  use.inputTokens += more.inputTokens;
  use.outputTokens += more.outputTokens;
};

export async function runFidelity(options: RunFidelityOptions): Promise<FidelityRun> {
  const { stack, models } = options;
  const material = options.material ?? FERNCLIFF;
  const checkpoints = [...(options.checkpoints ?? CHECKPOINTS)].sort((a, b) => a - b);
  const windowTokens = options.windowTokens ?? FIDELITY_WINDOW_TOKENS;
  const log = options.log ?? (() => {});
  const last = checkpoints.at(-1) ?? 0;
  // Frozen comparison trees before route-aware windows read the bare model key.
  stack.noteContextWindow(models.summariser.profile.model, windowTokens);
  stack.noteContextWindow(models.summariser.profile, windowTokens);

  const registry = new stack.AgentRegistry(options.dir);
  const agent = registry.create({ name: "Fidelity", boxId: registry.box.id }) as AgentRecord;
  const conversation = "main";
  const said: unknown[] = [];
  const say = (entry: TranscriptEntry): void => {
    registry.appendTranscript(agent.id, entry, conversation);
    said.push(entry);
  };
  const use: Record<CallKind, Use> = { summarise: zero(), note: zero(), answer: zero() };
  let clock = START;
  const rollover = stack.rollover === undefined ? undefined : new stack.rollover.ConversationRollover({
    ask: async (_agentId, request) => {
      const written = await models.note({ system: request.system, prompt: request.prompt, maxTokens: request.maxTokens });
      if (written !== undefined) add(use.note, written.usage);
      else use.note.calls += 1;
      return written === undefined ? undefined : { text: written.text, truncated: written.truncated };
    },
    log,
    now: () => clock,
  });

  // The first day: every fact, with a little work between what the agent says.
  const dayOneAt = new Date(clock).toISOString();
  material.dayOne.forEach((line, index) => {
    say(line.said === "person" ? { role: "user", text: line.text, at: dayOneAt, fromPerson: true } : { role: "assistant", text: line.text, at: dayOneAt });
    if (line.said === "agent") for (const entry of workRounds(`d1x${index}`, 1, 2, dayOneAt)) say(entry);
  });
  for (const entry of workRounds("d1", 1, ROUNDS_A_DAY, dayOneAt)) say(entry);

  const observations: Observation[] = [];
  let compactions = 0, dropped = 0, handoffs = 0;
  for (let day = 2; compactions < last && day <= last * 3 + 2; day++) {
    clock = START + (day - 1) * DAY_MS;
    if (rollover !== undefined && await rollover.open({ registry, agentId: agent.id, conversation })) handoffs += 1;
    const before = compactions;
    await stack.compactHistory({
      history: registry.readTranscript(agent.id, conversation) as TranscriptEntry[],
      agent, registry,
      client: models.summariser.client,
      provider: models.summariser.profile,
      log,
      onCompacted: event => {
        compactions += 1;
        if (!event.summarised) dropped += 1;
      },
      conversation,
      meter: (kind, _profile, usage) => {
        if (kind === "summarize") add(use.summarise, { inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0 });
      },
    });
    if (compactions > before && checkpoints.includes(compactions)) {
      const messages = stack.historyToMessages(registry.readTranscript(agent.id, conversation) as TranscriptEntry[]);
      const reply = await models.answer({ messages, questions: questionsOf(material.facts), system: PROBE_SYSTEM, maxTokens: PROBE_MAX_TOKENS });
      add(use.answer, reply.usage);
      const answers = answersOf(reply.text, material.facts.length);
      observations.push({
        n: compactions, handoffs,
        requestTokens: Math.ceil(requestText(messages).length / CHARS_PER_TOKEN),
        answers: material.facts.map((fact, index) => ({ fact: fact.id, answer: answers[index]!, verdict: verdictOf(fact, answers[index]!) })),
      });
      log(`after ${compactions} compaction(s) and ${handoffs} handoff(s): ${observations.at(-1)!.answers.filter(one => one.verdict === "hit").length}/${material.facts.length} facts answered`);
      await options.at?.({ n: compactions, handoffs, messages });
    }
    const at = new Date(clock).toISOString();
    say({ role: "user", text: material.routine.person.replaceAll("{day}", String(day)), at, fromPerson: true });
    say({ role: "assistant", text: material.routine.agent, at });
    for (const entry of workRounds(`d${day}`, day, ROUNDS_A_DAY, at)) say(entry);
  }

  const record = registry.readTranscript(agent.id, conversation) as { kind?: string }[];
  const kept = record.filter(entry => entry.kind !== "summary");
  return {
    material: material.name, windowTokens, observations, compactions, dropped, handoffs, rollover: rollover !== undefined,
    record: { said: said.length, machinery: record.length - kept.length, intact: JSON.stringify(kept) === JSON.stringify(said) },
    use,
  };
}

// ── The stand-ins ────────────────────────────────────────

const estimate = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

/** The agent's facts that appear in a text: what a careful writer shown that text would keep. */
const agentFactsIn = (material: Material, text: string): string[] => material.facts.filter(fact => fact.said === "agent" && text.includes(fact.text)).map(fact => fact.text);

/**
 * Deterministic stand-ins for the three models (see the head of this file for what they keep).
 * `noteFails` makes every handoff unwritable, so the summary at the bound goes on being carried —
 * the path a conversation takes when the note writer is down.
 */
export function scriptedModels(material: Material = FERNCLIFF, options: { noteFails?: boolean; model?: string } = {}): FidelityModels {
  const model = options.model ?? "fidelity-scripted-model";
  const profile = { label: "fidelity-scripted", model, maxTokens: 4_096, keyEnv: "FIDELITY_SCRIPTED_KEY", vision: false } as unknown as ProviderProfile;
  const client = {
    messages: {
      create: async (request: { messages: { content: string }[] }) => {
        const prompt = request.messages[0]!.content;
        const kept = agentFactsIn(material, prompt).map(line => `- ${line}`);
        const text = ["**Threads**", "- the report, in progress", "**Done**", "- routine work on the readings", "**State**", ...(kept.length > 0 ? kept : ["- working"]), "**Artifacts**", "none"].join("\n");
        return { content: [{ type: "text", text }], usage: { input_tokens: estimate(prompt), output_tokens: estimate(text) } };
      },
    },
  } as unknown as Anthropic;
  return {
    summariser: { client, profile },
    note: async ({ prompt }) => {
      if (options.noteFails === true) return undefined;
      const kept = agentFactsIn(material, prompt).map(line => `- ${line}`);
      const text = ["## Goals", "- the report", "## Facts to keep", ...(kept.length > 0 ? kept : ["(none)"]), "## Next step", "- carry on"].join("\n");
      return { text, truncated: false, usage: { inputTokens: estimate(prompt), outputTokens: estimate(text) } };
    },
    answer: async ({ messages, questions }) => {
      const sent = requestText(messages);
      const holds = (form: string) => sent.toLowerCase().includes(form.toLowerCase());
      const text = material.facts.map((fact, index) => {
        if (fact.expect.every(group => group.some(holds))) return `${index + 1}. ${fact.expect.map(group => group.find(holds)!).join("; ")}`;
        const wrong = (fact.wrong ?? []).find(holds);
        return `${index + 1}. ${wrong ?? "not known"}`;
      }).join("\n");
      return { text, usage: { inputTokens: estimate(sent) + estimate(questions), outputTokens: estimate(text) } };
    },
  };
}

// ── The live models ────────────────────────────────────────

export interface LiveTier {
  model: ModelCall;
  profile: ProviderProfile;
}

const textOf = (message: Anthropic.Message): string => message.content.filter((block): block is Anthropic.TextBlock => block.type === "text").map(block => block.text).join("\n").trim();
const usageOf = (message: Anthropic.Message): Omit<Use, "calls"> => ({ inputTokens: message.usage?.input_tokens ?? 0, outputTokens: message.usage?.output_tokens ?? 0 });

/** The questions after the request, as the person's next message: joined to a trailing user message, since two in a row are refused. */
export function withQuestions(messages: readonly Anthropic.MessageParam[], questions: string): Anthropic.MessageParam[] {
  const last = messages.at(-1);
  if (last?.role !== "user") return [...messages, { role: "user", content: questions }];
  const blocks = typeof last.content === "string" ? [{ type: "text" as const, text: last.content }] : last.content;
  return [...messages.slice(0, -1), { role: "user", content: [...blocks, { type: "text", text: questions }] }];
}

/**
 * The real models: compaction is given the agent's model and picks its summary model from it as a
 * turn does; the handoff is written by the summary model, as the orchestrator writes it; the probes
 * are answered by the agent's model.
 */
export function liveModels(tiers: { primary: LiveTier; summary: LiveTier }): FidelityModels {
  const client = { messages: { create: (params: Anthropic.MessageCreateParams) => tiers.primary.model(params, "create") } } as unknown as Anthropic;
  return {
    summariser: { client, profile: tiers.primary.profile },
    note: async ({ system, prompt, maxTokens }) => {
      const message = await tiers.summary.model({ model: tiers.summary.profile.model, max_tokens: maxTokens, system, messages: [{ role: "user", content: prompt }] }, "create");
      const text = textOf(message);
      return text === "" ? undefined : { text, truncated: message.stop_reason === "max_tokens", usage: usageOf(message) };
    },
    answer: async ({ messages, questions, system, maxTokens }) => {
      const message = await tiers.primary.model({ model: tiers.primary.profile.model, max_tokens: maxTokens, system, messages: withQuestions(messages, questions) }, "create");
      return { text: textOf(message), usage: usageOf(message) };
    },
  };
}
