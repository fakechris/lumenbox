/**
 * Host-owned declarative outbound send gate for routines (INV-2960).
 *
 * Only routines that opt into host delivery use this tool. Skill-owned tools use normal tool policy.
 * The host computes the routine's content hash from `SKILL.md` + helper scripts (never from model
 * input), verifies it against the host-side `RoutineGrantLedger` (INV-2961) and `PolicyGate`, and:
 *   - delivers directly through the host carrier when an active hash-bound grant allows it;
 *   - otherwise intercepts the send, parks a single deduplicated draft in `OutboxDrafts` (INV-2816),
 *     and records a host-verifiable blocked outcome so the routine run cannot settle as `done` or
 *     pollute business delivery chats.
 */

import { askedBy } from "./turn-principal.ts";
import { createHash } from "node:crypto";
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
import { processOf } from "./routine-process.ts";
import { markRoutineParked } from "./routine-outcome.ts";
import type { BoxClient } from "../box/client.ts";
import { parseSkillFile, type Skill } from "./skills.ts";
import type { ToolContext } from "./tools.ts";
import type { ToolOutcome } from "./tool-outcome.ts";

export const ROUTINE_OUTBOUND_TOOL = "SendRoutineMessage";

/** Transcript marker prefix emitted when the host intercepts a routine send into Outbox. */
export const ROUTINE_OUTBOUND_BLOCKED_PREFIX = "Outcome: blocked — ";

export interface RoutineDelivery {
  incident?: string;
  slug: string;
  agentId: string;
  grantId: string;
  boxId?: string;
  declaration: RoutineOutboundDeclaration;
}

export interface RoutineOutboundResolution {
  slug: string;
  boxId?: string;
  /** Empty when `unverified` says why the routine's files could not all be read in full. */
  contentHash: string;
  /** Why the host could not read every file of the routine: nothing it declares may be sent (INV-2972). */
  unverified?: string;
  /** The routine's folder and its files as read for the hash, by path relative to it (and the check script by its own name). */
  dir: string;
  files: Readonly<Record<string, string>>;
  declared?: readonly RoutineOutboundDeclaration[];
  ownerPrincipalId?: string;
}

export interface RoutineOutboundBridge {
  unavailable?(): boolean;
  required?(slug: string, agentId: string, declared: boolean): boolean;
  /** What the routine declares it sends, from the skill catalog without reading its files; undefined when it declares nothing. */
  declared(slug: string, agentId: string): Promise<readonly RoutineOutboundDeclaration[] | undefined>;
  /** Resolves the routine's host-computed version hash, box identity, and owner principal. */
  resolve(slug: string, agentId: string): Promise<RoutineOutboundResolution | undefined>;
  /** Carries an authorized routine message through the host's outbound door. */
  deliver(input: RoutineDelivery & { chatKey: string; body: string }): Promise<import("./routine-resolve.ts").DeliveryOutcome>;
}


export function declaresSend(resolved: RoutineOutboundResolution, send: RoutineOutboundDeclaration): boolean {
  return resolved.declared?.some(item => item.action === send.action && item.channel === send.channel && item.target === send.target) === true;
}

export function routineOutboundToolDefinition(): Anthropic.Tool {
  return {
    name: ROUTINE_OUTBOUND_TOOL,
    description:
      "Deliver through a host channel when the routine requests it. Never substitute for a skill's own sender. " +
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

/** Bounds on a routine's folder: past them the host cannot vouch for it, and nothing it declares is sent. */
const MAX_ROUTINE_FILES = 200;
const MAX_ROUTINE_DEPTH = 6;

export type RoutineFiles = {
  readFile: (path: string) => Promise<{ content?: string; truncated?: boolean }>;
  listDir: (path: string) => Promise<{ entries: readonly { name: string; type: string; target_type?: string }[] }>;
};

/**
 * Every file that defines what a routine does, read from the box (never from model input; INV-2972).
 *
 * That is every file under the routine's folder, subfolders included, plus its `check` script when it
 * lives elsewhere: SKILL.md can run or read any of them (`sh scripts/alert.sh`, a message template, a
 * config naming the chat), so a hash over SKILL.md and the top-level files alone let a script one
 * folder down change after approval. Files outside the folder that the routine merely reads are its
 * input, not its definition. A file the host cannot read in full — cut short, undecodable, or past
 * the bounds — throws: an unverifiable routine sends nothing.
 */
export async function readRoutineFiles(box: RoutineFiles, skill: { path: string; check?: string }): Promise<{ dir: string; files: Record<string, string> }> {
  const dir = posix.dirname(skill.path);
  const files: Record<string, string> = Object.create(null);
  const readWhole = async (abs: string, name: string) => {
    const read = await box.readFile(abs);
    if (read.truncated === true) throw new Error(`${name} is too large for the host to read in full`);
    if (read.content === undefined) throw new Error(`${name} has no readable content`);
    files[name] = read.content;
  };
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > MAX_ROUTINE_DEPTH) throw new Error(`its folder is nested deeper than ${MAX_ROUTINE_DEPTH} levels`);
    const listed = await box.listDir(rel === "" ? dir : posix.join(dir, rel));
    for (const entry of [...listed.entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const name = rel === "" ? entry.name : posix.join(rel, entry.name);
      if (Object.keys(files).length >= MAX_ROUTINE_FILES) throw new Error(`its folder holds more than ${MAX_ROUTINE_FILES} files`);
      if (entry.type === "directory") await walk(name, depth + 1);
      else if (entry.type === "file" || (entry.type === "symlink" && entry.target_type === "file")) await readWhole(posix.join(dir, name), name);
      else throw new Error(`Cannot verify ${name} (${entry.type})`);
    }
  };
  await walk("", 0);
  if (files["SKILL.md"] === undefined) throw new Error("Missing SKILL.md");
  const check = skill.check?.trim() ?? "";
  const checkPath = check === "" ? undefined : check.startsWith("/") ? check : posix.join(dir, check);
  if (checkPath !== undefined) {
    const relative = posix.relative(dir, checkPath);
    if (relative.startsWith("../")) await readWhole(checkPath, checkPath);
    else if (files[relative] === undefined) throw new Error(`Missing check script: ${check}`);
  }
  return { dir, files };
}

/** The host-side SHA-256 content hash of a routine: every file `readRoutineFiles` reads. */
export async function computeRoutineContentHash(box: RoutineFiles, skill: { path: string; check?: string }): Promise<string> {
  return routineContentHash((await readRoutineFiles(box, skill)).files);
}

/**
 * Ensures `SendRoutineMessage` is resident only inside routine runs (never deferred or offered
 * on ordinary person-to-agent turns), mirroring `applyRoutineOutcomeRoster` (INV-2958).
 */
/** Shared non-isolated host tool deps spread into each ToolContext in turn.ts. */
export function hostExtrasForTurn<T extends { orgKnowledge?: unknown; outbox?: unknown; comments?: unknown; routineOutbound?: unknown; routineRunOf?: (conversation: string, workId?: string) => { id: string } | undefined }>(
  deps: T,
  isolated: boolean, workId?: string, parent?: ToolContext["routineParent"]
): Pick<T, "orgKnowledge" | "outbox" | "comments" | "routineOutbound" | "routineRunOf"> & { routineOriginOf?: T["routineRunOf"]; routineParent?: ToolContext["routineParent"] } {
  // The live routine Run, so the outcome and Outbox tools record on it as they are called (INV-2973).
  const run = !workId || deps.routineRunOf === undefined ? {} : { routineRunOf: ((conversation: string) => {
    const active = deps.routineRunOf?.(conversation, workId);
    return active?.id === workId ? active : undefined;
  }) as T["routineRunOf"] };
  const scope = parent ? { ...run, routineParent: parent } : run;
  if (isolated) return scope;
  return {
    ...scope,
    // A child can record a refusal on the exact originating run. Never let it
    // report outcomes or make structured sends under that run's identity.
    ...(parent?.runId ? { routineOriginOf: ((conversation: string) => {
      if (conversation !== parent.conversation) return undefined;
      const active = deps.routineRunOf?.(conversation, parent.runId);
      return active?.id === parent.runId ? active : undefined;
    }) as T["routineRunOf"] } : {}),
    ...(deps.orgKnowledge !== undefined ? { orgKnowledge: deps.orgKnowledge } : {}),
    ...(deps.outbox !== undefined ? { outbox: deps.outbox } : {}),
    ...(deps.comments !== undefined ? { comments: deps.comments } : {}), // a comment on the work is answered by the agent itself, not a fork (INV-3346)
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
  // Make the existing tool resident, never add it back over an agent or sandbox restriction.
  const tool = roster.deferred.find(t => t.name === ROUTINE_OUTBOUND_TOOL);
  if (!tool) return roster;
  return { resident: [...roster.resident, tool], deferred: roster.deferred.filter(t => t !== tool) };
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
    input.routine.contentHash, input.body, input.routine.boxId
  );
  if (existing !== undefined) return { id: existing.id, deduplicated: true };

  const task = currentTaskOf(context as never) as { id: string; level?: number } | undefined;
  const id = outbox.newId();
  const description = draftDescription({ id, kind: "message", target: input.chatKey, body: input.body });
  // A run nobody speaks in asks for its routine's owner, whom the routine names by roster id.
  const person = context.caller?.userId !== undefined ? askedBy(context.caller) : input.ownerPrincipalId === undefined ? {} : { principalId: input.ownerPrincipalId, personId: input.ownerPrincipalId };
  const approval = context.policy.requestConfirmation({
    ...person,
    ...(context.work ? { returnTo: { work: context.work, conversation: context.conversation ?? "main" } } : {}),
    agentId: context.agent.id,
    agentName: context.agent.profile.name,
    description,
    action: `send a message for routine ${input.routine.slug}`,
    phrase: { en: `send a message for routine ${input.routine.slug}`, zh: `代表定时任务「${input.routine.slug}」对外发送消息` },
    why: input.why,
    ...(task?.level !== undefined ? { taskLevel: task.level as 1 | 2 | 3 | 4 | 5 } : {}),
    ...(context.turnId !== undefined ? { turnId: context.turnId } : {}),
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
  const run = context.routineRunOf?.(conversation);
  const slug = run?.routineSlug;
  if (!slug || !run?.id || run.id !== context.routineRunId || context.routineParent || run.state !== "taken") {
    return { text: `Outcome: refused — ${ROUTINE_OUTBOUND_TOOL} is only available inside a routine run.`, isError: true };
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

  const { toolGateRequest } = await import("./run-later-gate.ts");
  const resolved = await bridge.resolve(slug, context.agent.id);
  if (context.routineRunOf?.(conversation) !== run || run.state !== "taken" || run.resources?.active === false ||
      context.policy.isStopped(context.agent.id) || run.clarifying || run.declared?.needsHuman) {
    return { text: "Outcome: refused — the run ended or requested help. Nothing was sent.", isError: true };
  }
  if (resolved === undefined || resolved.unverified !== undefined) {
    const why = resolved?.unverified === undefined ? "" : ` (${resolved.unverified})`;
    return { text: `Outcome: refused — routine "${slug}" could not be verified on disk${why}; nothing was sent.`, isError: true };
  }

  // A different wording, grant or file version cannot prove that an earlier write
  // was lost. The run itself scopes this hold. Check before creating a draft too.
  const route = JSON.stringify([declaration.action, declaration.channel, declaration.target]);
  const held = (state: "pending" | "queued" | "unconfirmed"): ToolOutcome => ({
    outcome: "unknown", isError: true,
    text: "Outcome: " + state + " — delivery to " + chatKey + " may have succeeded. Do not resend or rephrase. Verify the recipient's receipt first.",
  });
  const prior = run?.deliveryHolds?.get(route);
  if (prior) return held(prior);

  const checkPayload = {
    slug: resolved.slug,
    contentHash: resolved.contentHash,
    action: declaration.action as RoutineOutboundAction,
    channel: declaration.channel,
    target: declaration.target,
  };
  const declaredMatch = declaresSend(resolved, declaration);
  const grantVerdict = context.policy.checkRoutineOutbound({ ...checkPayload, agentId: context.agent.id });
  const decision = context.policy.check({
    ...toolGateRequest(ROUTINE_OUTBOUND_TOOL, { ...input, ...declaration }, context),
    routineOutbound: checkPayload,
  });

  // Unreadable grant records prove nothing either way: refused, never parked as "not yet granted".
  if (!grantVerdict.allowed && grantVerdict.reason === "unreadable") return { text: `Outcome: refused — ${grantVerdict.message} Nothing was sent.`, isError: true };
  if (declaredMatch && decision.allow && grantVerdict.allowed) {
    const deliver = (incident?: string) => bridge.deliver({
      ...(incident ? { incident } : {}),
      chatKey,
      body,
      slug: resolved.slug,
      agentId: context.agent.id,
      grantId: grantVerdict.proof.id,
      ...(resolved.boxId ? { boxId: resolved.boxId } : {}),
      declaration,
    });
    const key = createHash("sha256").update(JSON.stringify([resolved.boxId, resolved.contentHash, grantVerdict.proof.id, declaration.action, declaration.channel, declaration.target, body])).digest("hex");
    if (run) run.deliveryHolds ??= new Map();
    run?.deliveryHolds?.set(route, "pending"); // reserve synchronously, before entering the transport
    let sent: import("./routine-resolve.ts").DeliveryOutcome;
    try { sent = run?.incident ? await run.incident.send(chatKey, declaration.action, body, deliver) : await deliver(); }
    catch { sent = { delivered: false }; }
    if (!sent.delivered && !sent.notSent) {
      const state = sent.queued ? "queued" : "unconfirmed";
      run?.deliveryHolds?.set(route, state);
      return held(state);
    }
    run?.deliveryHolds?.delete(route);
    if (sent.delivered) {
      run?.failedDeliveries?.delete(key);
      return {
        text: `Outcome: delivered — authorized by routine grant ${grantVerdict.proof.id}; sent to ${chatKey}.`,
      };
    }
    if (run) run.failedDeliveries ??= new Map();
    run?.failedDeliveries?.set(key, sent.why ?? "The message was not sent.");
    return { text: "Outcome: failed — nothing was sent to " + chatKey + ". " + (sent.why ?? ""), outcome: "failed", isError: true };
  }

  // Hard operator deny (rules.yaml deny, spend/stop, etc.) stays refused and does NOT park in Outbox.
  if (!decision.allow && !decision.outboxAsk && decision.approval === undefined) {
    return { text: `Outcome: refused — ${decision.reason}`, isError: true };
  }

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
  // On the Run, as it happens: even if the model omits ReportRoutineOutcome or reports `done`, the run is blocked (INV-2973).
  markRoutineParked(context.routineRunOf, conversation, { draftId: parked.id, reason: `outbound send intercepted into Outbox (${parked.id}: ${reason})` });
  const detail = !grantVerdict.allowed ? grantVerdict.message : "policy requires human confirmation for this outbound send";
  const prefix = parked.deduplicated
    ? `${ROUTINE_OUTBOUND_BLOCKED_PREFIX}already parked in Outbox as ${parked.id} (${reason})`
    : `${ROUTINE_OUTBOUND_BLOCKED_PREFIX}parked in Outbox as ${parked.id} (${reason})`;
  return {
    text: `${prefix}. ${detail} Nothing was sent. A person can approve sending this message or grant routine "${resolved.slug}" version ${resolved.contentHash.slice(0, 12)} in Needs you.`,
  };
}

/** Builds the host's RoutineOutboundBridge over the box skill catalog and outbound delivery door. */
/** Builds the routine outbound bridge directly from an Orchestrator-like host, keeping orchestrator.ts compact. */
export function reviewSources(host: Pick<import("./orchestrator.ts").Orchestrator, "registry" | "skillsFor" | "boxClient" | "boxEntryOf">) {
  return {
    readInput: (id: string, conversation: string) => host.registry.readAllContextTranscripts(id, conversation),
    definition: async (agent: string, slug: string, revision: string | undefined) => {
      const resolved = await routineOutboundForHost(host, {}).resolve(slug, agent);
      if (!resolved?.contentHash || resolved.unverified || processOf(parseSkillFile(resolved.files["SKILL.md"] ?? "")).process?.revision !== revision) return undefined;
      return routineContentHash(resolved.files);
    },
  };
}

export function routineOutboundForHost(
  host: {
    scheduler?: Pick<import("./schedule.ts").Scheduler, "keyOf" | "revisions" | "routes">;
    boxEntryOf: (agentId: string) => { id: string };
    skillsFor: (boxId: string) => { refresh: () => Promise<{ skills: readonly Skill[] }> };
    boxClient: (agentId: string) => BoxClient | undefined;
  },
  options: {
    ownerOfAgent?: (agentId: string) => string | undefined;
    deliverRoutineOutbound?: (chatKey: string, text: string, meta: RoutineDelivery) => Promise<import("./routine-resolve.ts").DeliveryOutcome>;
  }
): RoutineOutboundBridge {
  return createRoutineOutboundBridge({
    skillsFor: async id => {
      const entry = host.boxEntryOf(id);
      return { boxId: entry.id, skills: (await host.skillsFor(entry.id).refresh()).skills };
    },
    boxFor: id => host.boxClient(id),
    unavailable: () => !!host.scheduler?.routes.unavailable,
    required: (slug, agent, declared) => host.scheduler?.routes.required(host.scheduler.keyOf({ slug, boxId: host.boxEntryOf(agent).id }), declared) ?? declared,
    grantHash: (slug, agent, boxId, hash) => {
      if (!host.scheduler || !hash) return hash;
      const key = host.scheduler.keyOf({ slug, boxId });
      const epoch = host.scheduler.routes.epoch(key);
      const approved = host.scheduler.revisions.grantHash(key, agent, hash);
      return epoch ? createHash("sha256").update(JSON.stringify([epoch, approved])).digest("hex") : approved;
    },
    ...(options.ownerOfAgent !== undefined ? { ownerOf: options.ownerOfAgent } : {}),
    ...(options.deliverRoutineOutbound !== undefined ? { deliver: options.deliverRoutineOutbound } : {}),
  });
}

export function createRoutineOutboundBridge(deps: {
  skillsFor: (agentId: string) => Promise<{ boxId?: string; skills: readonly Skill[] }>;
  boxFor: (agentId: string) => BoxClient | undefined;
  unavailable?: () => boolean;
  required?: RoutineOutboundBridge["required"];
  grantHash?: (slug: string, agent: string, box: string | undefined, hash: string) => string;
  ownerOf?: (agentId: string) => string | undefined;
  deliver?: (chatKey: string, text: string, meta: RoutineDelivery) => Promise<import("./routine-resolve.ts").DeliveryOutcome>;
}): RoutineOutboundBridge {
  return {
    unavailable: deps.unavailable,
    required: deps.required,
    async declared(slug, agentId) {
      const { skills } = await deps.skillsFor(agentId);
      const outbound = skills.find(candidate => candidate.slug === slug)?.outbound;
      return outbound === undefined || outbound.length === 0 ? undefined : outbound;
    },
    async resolve(slug, agentId) {
      const box = deps.boxFor(agentId);
      if (box === undefined) return undefined;
      const { boxId, skills } = await deps.skillsFor(agentId);
      const skill = skills.find(candidate => candidate.slug === slug);
      if (skill === undefined) return undefined;
      const read = await readRoutineFiles(box, skill).then(
        got => ({ ...got, contentHash: routineContentHash(got.files) }),
        (error: unknown) => ({ dir: posix.dirname(skill.path), files: {} as Record<string, string>, contentHash: "", unverified: error instanceof Error ? error.message : String(error) })
      );
      const meta = parseSkillFile(read.files["SKILL.md"] ?? "").meta;
      const declaration = routineOutboundFrom(skill.slug, meta.outbound);
      if ("problem" in declaration || (meta.check?.trim() ?? "") !== (skill.check?.trim() ?? "")) return undefined;
      if (declaration.outbound?.length) deps.required?.(slug, agentId, true);
      const ownerPrincipalId = deps.ownerOf?.(agentId);
      return {
        slug: skill.slug,
        ...(boxId !== undefined ? { boxId } : {}),
        ...read,
        contentHash: deps.grantHash?.(slug, agentId, boxId, read.contentHash) ?? read.contentHash,
        ...(declaration.outbound !== undefined ? { declared: declaration.outbound } : {}),
        ...(ownerPrincipalId !== undefined ? { ownerPrincipalId } : {}),
      };
    },
    async deliver({ chatKey, body, ...meta }) {
      if (deps.deliver === undefined) {
        return { delivered: false, notSent: true, why: "no chat door is configured for routine outbound delivery" };
      }
      return deps.deliver(chatKey, body, meta);
    },
  };
}
