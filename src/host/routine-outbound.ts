/**
 * Host-owned declarative outbound send gate for routines (INV-2960).
 *
 * Routines send external messages through `SendRoutineMessage` rather than shelling out to IM CLIs.
 * The host computes the routine's content hash from `SKILL.md` + helper scripts (never from model
 * input), verifies it against the host-side `RoutineGrantLedger` (INV-2961) and `PolicyGate`, and:
 *   - delivers directly through the host carrier when an active hash-bound grant allows it;
 *   - otherwise intercepts the send, parks a single deduplicated draft in `OutboxDrafts` (INV-2816),
 *     and records a host-verifiable blocked outcome so the routine run cannot settle as `done` or
 *     pollute business delivery chats.
 */

import { posix } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { currentTaskOf } from "./autonomy-level.ts";
import { draftDescription, type DraftRoutine, type DraftRoutineReason } from "./outbox-drafts.ts";
import {
  ROUTINE_OUTBOUND_ACTIONS,
  type RoutineOutboundAction,
  type RoutineOutboundDeclaration,
  routineContentHash,
  routineOutboundFrom,
} from "./routine-grants.ts";
import { isRoutineConversation, routineOfConversation } from "./routine-session.ts";
import type { BoxClient } from "../box/client.ts";
import type { Skill } from "./skills.ts";
import type { ToolContext } from "./tools.ts";
import type { ToolOutcome } from "./tool-outcome.ts";

export const ROUTINE_OUTBOUND_TOOL = "SendRoutineMessage";

/** Transcript marker prefix emitted when the host intercepts a routine send into Outbox. */
export const ROUTINE_OUTBOUND_BLOCKED_PREFIX = "Outcome: blocked — ";

export interface RoutineOutboundResolution {
  slug: string;
  boxId?: string;
  contentHash: string;
  declared?: readonly RoutineOutboundDeclaration[];
  ownerPrincipalId?: string;
}

export interface RoutineOutboundBridge {
  /** Resolves the routine's host-computed version hash, box identity, and owner principal. */
  resolve(slug: string, agentId: string): Promise<RoutineOutboundResolution | undefined>;
  /** Carries an authorized routine message through the host's outbound door. */
  deliver(input: {
    chatKey: string;
    body: string;
    slug: string;
    agentId: string;
    grantId: string;
    declaration: RoutineOutboundDeclaration;
  }): Promise<{ delivered: boolean; why?: string }>;
}

export interface RoutineOutboundBlocked {
  draftId: string;
  reason: string;
}

export function routineOutboundToolDefinition(): Anthropic.Tool {
  return {
    name: ROUTINE_OUTBOUND_TOOL,
    description:
      "Send an external message from a routine through the host's declarative outbound gate instead of raw shell IM CLIs. " +
      "If the routine's current version has a human-approved structured grant for this action, channel, and target, the host delivers it immediately. " +
      "Otherwise the host intercepts it, parks it in Outbox for human approval (one-off or standing grant for this version), and marks this send blocked.",
    input_schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...ROUTINE_OUTBOUND_ACTIONS] },
        channel: { type: "string", description: "Channel family such as dingtalk, feishu, telegram, slack, email, or webhook." },
        target: { type: "string", description: "Exact chat/group/recipient identifier (never a wildcard)." },
        body: { type: "string", description: "Exact message words to send." },
        why: { type: "string", description: "One line explaining why this message should be sent now." },
      },
      required: ["action", "channel", "target", "body", "why"],
    },
  };
}

/** Normalizes a routine outbound target into structured declaration fields plus host chatKey. */
export function normalizeRoutineOutboundTarget(
  actionRaw: string,
  channelRaw: string,
  targetRaw: string
): { declaration: RoutineOutboundDeclaration; chatKey: string } | { error: string } {
  const action = actionRaw.trim().toLowerCase();
  const channel = channelRaw.trim().toLowerCase();
  const rawTarget = targetRaw.trim();
  const prefix = `${channel}:`;
  const target = rawTarget.toLowerCase().startsWith(prefix) ? rawTarget.slice(prefix.length) : rawTarget;
  const parsed = routineOutboundFrom("routine", `${action}:${channel}:${target}`);
  if ("problem" in parsed || parsed.outbound === undefined || parsed.outbound.length !== 1) {
    return { error: "problem" in parsed ? parsed.problem : "action, channel, and target are required." };
  }
  const declaration = parsed.outbound[0]!;
  return { declaration, chatKey: `${declaration.channel}:${declaration.target}` };
}

/**
 * Computes the host-side SHA-256 content hash for a routine skill by reading `SKILL.md`,
 * all listed helpers, and any `check` script from the box (never trusting model-supplied hashes).
 */
export async function computeRoutineContentHash(
  readFile: (path: string) => Promise<string>,
  skill: { path: string; helpers?: readonly string[]; check?: string }
): Promise<string> {
  const dir = posix.dirname(skill.path);
  const files: Record<string, string> = {};
  files["SKILL.md"] = await readFile(skill.path);
  const extras = new Set<string>();
  for (const helper of skill.helpers ?? []) extras.add(helper);
  if (skill.check !== undefined && skill.check.trim() !== "") extras.add(skill.check.trim());
  for (const rel of extras) {
    const clean = rel.replace(/^\/+/, "");
    const abs = rel.startsWith("/") ? rel : posix.join(dir, clean);
    try {
      files[clean] = await readFile(abs);
    } catch {
      // Missing optional helper is omitted deterministically; adding/creating it later changes the hash.
    }
  }
  return routineContentHash(files);
}

/**
 * Ensures `SendRoutineMessage` is resident only inside routine runs (never deferred or offered
 * on ordinary person-to-agent turns), mirroring `applyRoutineOutcomeRoster` (INV-2958).
 */
/** Shared non-isolated host tool deps spread into each ToolContext in turn.ts. */
export function hostExtrasForTurn<T extends { orgKnowledge?: unknown; outbox?: unknown; routineOutbound?: unknown }>(
  deps: T,
  isolated: boolean
): Pick<T, "orgKnowledge" | "outbox" | "routineOutbound"> {
  if (isolated) return {};
  return {
    ...(deps.orgKnowledge !== undefined ? { orgKnowledge: deps.orgKnowledge } : {}),
    ...(deps.outbox !== undefined ? { outbox: deps.outbox } : {}),
    ...(deps.routineOutbound !== undefined ? { routineOutbound: deps.routineOutbound } : {}),
  };
}

export function applyRoutineOutboundRoster(
  roster: { resident: Anthropic.Tool[]; deferred: Anthropic.Tool[] },
  offered: boolean
): { resident: Anthropic.Tool[]; deferred: Anthropic.Tool[] } {
  if (!offered) {
    return {
      resident: roster.resident.filter(t => t.name !== ROUTINE_OUTBOUND_TOOL),
      deferred: roster.deferred.filter(t => t.name !== ROUTINE_OUTBOUND_TOOL),
    };
  }
  const hasResident = roster.resident.some(t => t.name === ROUTINE_OUTBOUND_TOOL);
  const deferred = roster.deferred.filter(t => t.name !== ROUTINE_OUTBOUND_TOOL);
  if (hasResident) return { resident: roster.resident, deferred };
  return { resident: [...roster.resident, routineOutboundToolDefinition()], deferred };
}

function parkRoutineDraft(
  context: ToolContext,
  input: {
    chatKey: string;
    body: string;
    why: string;
    routine: DraftRoutine;
    ownerPrincipalId?: string;
  }
): { id: string; deduplicated: boolean } | { error: string } {
  const outbox = context.outbox;
  if (outbox === undefined || context.policy === undefined) {
    return { error: "there is no Outbox or policy gate configured on this host" };
  }
  const existing = outbox.waitingRoutine?.(
    context.agent.id,
    input.routine.slug,
    input.routine.declaration,
    input.routine.contentHash
  );
  if (existing !== undefined) return { id: existing.id, deduplicated: true };

  const task = currentTaskOf(context as never) as { id: string; level?: number } | undefined;
  const id = outbox.newId();
  const description = draftDescription({ id, kind: "message", target: input.chatKey, body: input.body });
  const principalId = context.caller?.userId ?? input.ownerPrincipalId;
  const person = principalId === undefined ? {} : { principalId };
  const approval = context.policy.requestConfirmation({
    ...person,
    ...(context.work ? { returnTo: { work: context.work, conversation: context.conversation ?? "main" } } : {}),
    agentId: context.agent.id,
    agentName: context.agent.profile.name,
    description,
    action: `send a message for routine ${input.routine.slug}`,
    phrase: { en: `send a message for routine ${input.routine.slug}`, zh: `代表例行任务「${input.routine.slug}」对外发送消息` },
    why: input.why,
    ...(task?.level !== undefined ? { taskLevel: task.level as 1 | 2 | 3 | 4 | 5 } : {}),
  });
  outbox.record({
    ...person,
    ...(context.work ? { work: context.work } : {}),
    id,
    agentId: context.agent.id,
    agentName: context.agent.profile.name,
    conversation: context.conversation ?? "main",
    ...(task !== undefined ? { taskId: task.id } : {}),
    ...(task?.level !== undefined ? { level: task.level } : {}),
    kind: "message",
    target: input.chatKey,
    body: input.body,
    why: input.why,
    approvalId: approval.id,
    routine: input.routine,
  });
  return { id, deduplicated: false };
}

/** Executes the host-owned `SendRoutineMessage` declarative outbound gate. */
export async function dispatchRoutineOutbound(
  context: ToolContext,
  input: Record<string, unknown>
): Promise<ToolOutcome> {
  const conversation = context.conversation ?? "main";
  if (!isRoutineConversation(conversation)) {
    return { text: `Outcome: refused — ${ROUTINE_OUTBOUND_TOOL} is only available inside a routine run.`, isError: true };
  }
  const slug = routineOfConversation(conversation);
  if (slug === undefined) {
    return { text: `Outcome: refused — could not determine routine slug for conversation "${conversation}".`, isError: true };
  }
  const body = String(input.body ?? "");
  const why = String(input.why ?? "").trim();
  if (body.trim() === "" || why === "") {
    return { text: "Outcome: refused — body and why are required.", isError: true };
  }
  const normalized = normalizeRoutineOutboundTarget(
    String(input.action ?? ""),
    String(input.channel ?? ""),
    String(input.target ?? "")
  );
  if ("error" in normalized) {
    return { text: `Outcome: refused — ${normalized.error}`, isError: true };
  }
  const { declaration, chatKey } = normalized;
  const bridge = context.routineOutbound;
  if (bridge === undefined || context.policy === undefined) {
    return { text: "Outcome: refused — host routine outbound gate is not configured.", isError: true };
  }
  if (context.policy.isStopped(context.agent.id)) {
    return { text: "Outcome: refused — this agent is stopped by a person.", isError: true };
  }

  const resolved = await bridge.resolve(slug, context.agent.id);
  if (resolved === undefined) {
    return { text: `Outcome: refused — routine "${slug}" could not be verified on disk; nothing was sent.`, isError: true };
  }

  const checkPayload = {
    slug: resolved.slug,
    contentHash: resolved.contentHash,
    action: declaration.action as RoutineOutboundAction,
    channel: declaration.channel,
    target: declaration.target,
  };
  const grantVerdict = context.policy.checkRoutineOutbound({ ...checkPayload, agentId: context.agent.id });
  const decision = context.policy.check({
    kind: "tool",
    agentId: context.agent.id,
    agentName: context.agent.profile.name,
    ...(context.turnId !== undefined ? { turnId: context.turnId } : {}),
    ...(context.toolUseId !== undefined ? { callId: context.toolUseId } : {}),
    ...(context.caller?.userId !== undefined ? { principalId: context.caller.userId } : {}),
    tool: ROUTINE_OUTBOUND_TOOL,
    input: { action: declaration.action, channel: declaration.channel, target: declaration.target },
    routineOutbound: checkPayload,
  });

  if (decision.allow && grantVerdict.allowed) {
    const sent = await bridge.deliver({
      chatKey,
      body,
      slug: resolved.slug,
      agentId: context.agent.id,
      grantId: grantVerdict.proof.id,
      declaration,
    });
    if (sent.delivered) {
      return {
        text: `Outcome: delivered — authorized by routine grant ${grantVerdict.proof.id}; sent to ${chatKey}.`,
      };
    }
    return {
      text: `Outcome: failed — host delivery to ${chatKey} failed: ${sent.why ?? "the chat door did not confirm delivery"}.`,
      isError: true,
    };
  }

  // Hard operator deny (rules.yaml deny, spend/stop, etc.) stays refused and does NOT park in Outbox.
  if (!decision.allow && decision.approval === undefined) {
    if (grantVerdict.allowed || decision.reason !== grantVerdict.message) {
      return { text: `Outcome: refused — ${decision.reason}`, isError: true };
    }
  }

  const declaredMatch =
    resolved.declared === undefined ||
    resolved.declared.some(
      item =>
        item.action === declaration.action &&
        item.channel === declaration.channel &&
        item.target === declaration.target
    );
  // Unapproved routine, changed content hash, undeclared target, or taint/ask: intercept into Outbox.
  const reason: DraftRoutineReason = !declaredMatch
    ? "target_not_declared"
    : grantVerdict.allowed
      ? "policy_ask"
      : grantVerdict.reason;
  const routineMeta: DraftRoutine = {
    slug: resolved.slug,
    ...(resolved.boxId !== undefined ? { boxId: resolved.boxId } : {}),
    contentHash: resolved.contentHash,
    declaration,
    reason,
    ...(!grantVerdict.allowed && grantVerdict.expectedHash !== undefined ? { expectedHash: grantVerdict.expectedHash } : {}),
  };
  const parked = parkRoutineDraft(context, {
    chatKey,
    body,
    why,
    routine: routineMeta,
    ...(resolved.ownerPrincipalId !== undefined ? { ownerPrincipalId: resolved.ownerPrincipalId } : {}),
  });
  if ("error" in parked) {
    return { text: `Outcome: refused — ${parked.error}.`, isError: true };
  }
  const detail = !grantVerdict.allowed ? grantVerdict.message : "policy requires human confirmation for this outbound send";
  const prefix = parked.deduplicated
    ? `${ROUTINE_OUTBOUND_BLOCKED_PREFIX}already parked in Outbox as ${parked.id} (${reason})`
    : `${ROUTINE_OUTBOUND_BLOCKED_PREFIX}parked in Outbox as ${parked.id} (${reason})`;
  return {
    text: `${prefix}. ${detail} Nothing was sent. A person can approve sending this message or grant routine "${resolved.slug}" version ${resolved.contentHash.slice(0, 12)} in Needs you.`,
  };
}

/**
 * Inspects a routine run's transcript slice to detect whether the host intercepted an outbound send
 * into Outbox (`SendRoutineMessage` blocked or `Outbox` drafted). This is host-authoritative: even
 * if the model omits `ReportRoutineOutcome` or falsely reports `done`, the host knows the run blocked.
 */
/** Builds the host's RoutineOutboundBridge over the box skill catalog and outbound delivery door. */
/** Builds the routine outbound bridge directly from an Orchestrator-like host, keeping orchestrator.ts compact. */
export function routineOutboundForHost(
  host: {
    boxEntryOf: (agentId: string) => { id: string };
    skillsFor: (boxId: string) => { refresh: () => Promise<{ skills: readonly Skill[] }> };
    boxClient: (agentId: string) => BoxClient | undefined;
  },
  options: {
    ownerOfAgent?: (agentId: string) => string | undefined;
    deliverRoutineOutbound?: (chatKey: string, text: string, meta: { slug: string; agentId: string; grantId: string }) => Promise<{ delivered: boolean; why?: string }>;
  }
): RoutineOutboundBridge {
  return createRoutineOutboundBridge({
    skillsFor: async id => {
      const entry = host.boxEntryOf(id);
      return { boxId: entry.id, skills: (await host.skillsFor(entry.id).refresh()).skills };
    },
    boxFor: id => host.boxClient(id),
    ...(options.ownerOfAgent !== undefined ? { ownerOf: options.ownerOfAgent } : {}),
    ...(options.deliverRoutineOutbound !== undefined ? { deliver: options.deliverRoutineOutbound } : {}),
  });
}

export function createRoutineOutboundBridge(deps: {
  skillsFor: (agentId: string) => Promise<{ boxId?: string; skills: readonly Skill[] }>;
  boxFor: (agentId: string) => BoxClient | undefined;
  ownerOf?: (agentId: string) => string | undefined;
  deliver?: (chatKey: string, text: string, meta: { slug: string; agentId: string; grantId: string }) => Promise<{ delivered: boolean; why?: string }>;
}): RoutineOutboundBridge {
  return {
    async resolve(slug, agentId) {
      const box = deps.boxFor(agentId);
      if (box === undefined) return undefined;
      const { boxId, skills } = await deps.skillsFor(agentId);
      const skill = skills.find(candidate => candidate.slug === slug);
      if (skill === undefined) return undefined;
      const contentHash = await computeRoutineContentHash(async path => (await box.readFile(path)).content, skill);
      const ownerPrincipalId = deps.ownerOf?.(agentId);
      return {
        slug: skill.slug,
        ...(boxId !== undefined ? { boxId } : {}),
        contentHash,
        ...(skill.outbound !== undefined ? { declared: skill.outbound } : {}),
        ...(ownerPrincipalId !== undefined ? { ownerPrincipalId } : {}),
      };
    },
    async deliver({ chatKey, body, slug, agentId, grantId }) {
      if (deps.deliver === undefined) {
        return { delivered: false, why: "no chat door is configured for routine outbound delivery" };
      }
      return deps.deliver(chatKey, body, { slug, agentId, grantId });
    },
  };
}

export function routineOutboundBlockedAfter(
  entries: readonly unknown[],
  afterIndex: number
): RoutineOutboundBlocked | undefined {
  let blocked: RoutineOutboundBlocked | undefined;
  const toolNames = new Map<string, string>();
  for (let i = Math.max(0, afterIndex); i < entries.length; i += 1) {
    const entry = entries[i] as {
      role?: string;
      kind?: string;
      blocks?: Array<{ type?: string; id?: string; name?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }>;
    };
    if (entry.role === "assistant" && entry.kind === "blocks" && Array.isArray(entry.blocks)) {
      for (const block of entry.blocks) {
        if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
          toolNames.set(block.id, block.name);
        }
      }
      continue;
    }
    if (entry.role !== "user" || entry.kind !== "results" || !Array.isArray(entry.blocks)) continue;
    for (const block of entry.blocks) {
      if (block.type !== "tool_result" || block.is_error === true || typeof block.tool_use_id !== "string") continue;
      const toolName = toolNames.get(block.tool_use_id);
      if (toolName !== ROUTINE_OUTBOUND_TOOL && toolName !== "Outbox") continue;
      const content = typeof block.content === "string" ? block.content : "";
      const routineMatch = /^Outcome: blocked — (?:already )?parked in Outbox as (ob-[a-f0-9]+) \(([^)]+)\)/.exec(content);
      if (routineMatch !== null) {
        blocked = {
          draftId: routineMatch[1]!,
          reason: `outbound send intercepted into Outbox (${routineMatch[1]}: ${routineMatch[2]})`,
        };
        continue;
      }
      const outboxMatch = /^Outcome: in the Outbox as (ob-[a-f0-9]+),/.exec(content);
      if (outboxMatch !== null) {
        blocked = {
          draftId: outboxMatch[1]!,
          reason: `outbound draft parked in Outbox (${outboxMatch[1]}) waiting for approval`,
        };
      }
    }
  }
  return blocked;
}
