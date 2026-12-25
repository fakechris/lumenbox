/**
 * Whose work a model call belongs to (INV-3563): the request or the routine run at its root, and who in that work made it.
 *
 * Said once, when a turn opens, from the identities its admission already carries, and kept on every ledger row the turn
 * writes. It is never worked out from a clock, a name or a text: a row whose root nobody recorded reads as unlinked, and
 * a report counts it as that. Two facts are kept apart: `root` is the work, `parent` is who in it asked for this part.
 */

import type { InboundMessage, SpawnPoint } from "../agents/admitted-message.ts";
import type { Delegation } from "../agents/delegations.ts";
import { messageWorkId } from "../agents/work-attention.ts";

/** What set the work off. `shared`: one turn took up several pieces of work, and its cost cannot be split between them. */
export type UsageOrigin = "request" | "routine" | "event" | "proactive" | "shared";
export type UsageRole = "main" | "colleague" | "fork" | "delegate";

export interface UsagePlace { agentId: string; conversation: string }

export interface UsageSource {
  /** Absent when this turn was only told the root: the report takes the origin from the root's own turns. */
  origin?: UsageOrigin;
  /** The id of the request, or of the routine's run. Stable across days, retries and restarts. */
  root?: string;
  /** The routine a run is one of, by the scheduler's key: two routines of one name are two keys. */
  routine?: string;
  role: UsageRole;
  /** Who asked for this part. Absent on the main execution, or when nobody recorded it. */
  parent?: UsagePlace;
  /**
   * Which execution of its kind this is (INV-3586): the fork's id, or the id of the delegation a colleague is answering, which
   * is the id of the message that asked. An id that already exists and outlives a restart, so two delegations to one colleague
   * in one request are two. Absent on the main execution, on an engine (its `job` is that id), and when nobody recorded which.
   */
  execution?: string;
  /** A delegated engine's job: one start, however many model calls it makes. */
  job?: string;
  /** The parent's turn and the tool call in it that started this execution: a fork, a colleague's delegation, an engine's job. */
  turn?: string;
  step?: string;
  /**
   * On a shared turn: the pieces of work whose messages it took in, by the ids those messages carry (INV-3588). Each of them
   * can show the turn; its tokens stay under "shared", once. Absent when the turn serves one piece of work.
   */
  works?: string[];
}

/** The turn a tool is running in and its own call, as whatever it starts keeps them. */
export const spawnPoint = (context: { turnId?: string; toolUseId?: string }): SpawnPoint =>
  ({ ...(context.turnId !== undefined ? { turnId: context.turnId } : {}), ...(context.toolUseId !== undefined ? { step: context.toolUseId } : {}) });

export interface TurnSourceInput {
  agentId: string;
  conversation: string;
  inbound: readonly InboundMessage[];
  /** The turn carries a request's stamp: it descends from a person's message. */
  requested: boolean;
  /** Nobody asked for this turn (turn-standing.ts). */
  unrequested: boolean;
  run?: { id: string; key?: string; trigger?: string } | undefined;
  /** The work's identity and those it came through, first to last: the parent's own, handed down (derived-execution.ts). */
  lineage: { id: string; participants: readonly { agent: string; conversation: string }[] };
  fork?: { parent: string; id?: string; by?: SpawnPoint } | undefined;
  isFork: boolean;
  /** The delegations of the turn's request, and the messages this turn — or the one it goes on from after a restart — was opened by. */
  delegations?: readonly Delegation[] | undefined;
  resumed?: readonly string[] | undefined;
}

/**
 * The delegation a colleague's turn is answering: the one its opening messages are, by id (delegations.ts). Never the only one
 * open, never the latest: a turn opened by two, or by none on record, names neither.
 */
function answering(input: TurnSourceInput): Delegation | undefined {
  const named = new Set([...input.inbound.map(message => message.id), ...(input.resumed ?? [])]);
  const own = (input.delegations ?? []).filter(item => item.to === input.agentId && named.has(item.id));
  return own.length === 1 ? own[0] : undefined;
}

/** The work a message belongs to by the ids it carries. A result kept for a request set aside is that request's, whatever the conversation is on now. */
const workOfMessage = (message: InboundMessage): string | undefined => messageWorkId(message) ?? message.noticeOf;

const worksOf = (messages: readonly InboundMessage[]): string[] => [...new Set(messages.map(workOfMessage).filter(id => id !== undefined))];

function originOf(input: TurnSourceInput): UsageOrigin | undefined {
  const { run, inbound, requested, unrequested } = input;
  if (run) return run.trigger === "event" ? "event" : "routine";
  if (worksOf(inbound).length > 1) return "shared";
  // By what the message is a part of, never by who it is signed as: the host speaks in the person's place when it resumes a turn.
  if (requested || inbound.some(message => message.noticeOf !== undefined || message.execution?.source === "person")) return "request";
  if (unrequested && !inbound.some(message => message.jobBatch !== undefined)) return "proactive";
  switch (inbound.find(message => message.execution?.kind === "root")?.execution?.source) {
    case "integration": return "event";
    case "scheduler": return "routine";
    case "template": case "improve": case "operator": return "proactive";
    default: return undefined;
  }
}

export function turnSource(input: TurnSourceInput): UsageSource {
  const { lineage, agentId, conversation, fork, run } = input, { participants } = lineage;
  const origin = originOf(input);
  const at = participants.findIndex(one => one.agent === agentId && one.conversation === conversation), before = participants[at - 1];
  const parent = fork ? { agentId, conversation: fork.parent } : before && { agentId: before.agent, conversation: before.conversation };
  const started = fork ?? (parent && !input.isFork ? answering(input) : undefined);
  return {
    ...(origin ? { origin } : {}),
    root: run?.id ?? input.inbound.find(message => message.noticeOf !== undefined)?.noticeOf ?? lineage.id,
    ...(run?.key ? { routine: run.key } : {}),
    role: input.isFork ? "fork" : parent ? "colleague" : "main",
    ...(parent ? { parent } : {}),
    ...(started?.id !== undefined ? { execution: started.id } : {}),
    ...(started?.by?.turnId !== undefined ? { turn: started.by.turnId } : {}), ...(started?.by?.step !== undefined ? { step: started.by.step } : {}),
    ...(origin === "shared" ? { works: worksOf(input.inbound) } : {}),
  };
}

/** The most turns whose source is held: a turn's memory is written after it ends, never thousands of turns after. */
const HELD = 2_000;

export class TurnSources {
  private readonly held = new Map<string, UsageSource>();
  open(turnId: string, source: UsageSource): void {
    this.held.set(turnId, source);
    if (this.held.size > HELD) this.held.delete(this.held.keys().next().value!);
  }
  /** Messages of other work were taken into the running turn: what it spends from here serves both. */
  join(turnId: string, messages: readonly InboundMessage[]): void {
    const source = this.held.get(turnId);
    if (!source) return;
    // What the turn was on before is its root, or the works it already shares.
    const before = source.works ?? (source.root === undefined ? [] : [source.root]), works = [...new Set([...before, ...worksOf(messages)])];
    if (works.length > before.length) this.held.set(turnId, { ...source, origin: "shared", works });
  }
  of(turnId: string | undefined): UsageSource | undefined { return turnId === undefined ? undefined : this.held.get(turnId); }
}

/** What this process's calls are marked with: which environment it is, and which arm of which experiment. Beside the source, never instead of it. */
export interface UsageLabels { env?: string; experiment?: string; arm?: string }

export function usageLabels(env: Record<string, string | undefined>): UsageLabels {
  const said = (name: string) => { const value = env[name]?.trim(); return value ? value.slice(0, 80) : undefined; };
  const labels = { env: said("AGENTBOX_USAGE_ENV"), experiment: said("AGENTBOX_USAGE_EXPERIMENT"), arm: said("AGENTBOX_USAGE_ARM") };
  return Object.fromEntries(Object.entries(labels).filter(([, value]) => value !== undefined));
}
