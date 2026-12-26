/**
 * What each tool call does to the world, declared — and sorted by who it reaches and whether
 * it can be taken back, not by read versus write (INV-691).
 *
 * The earlier vocabulary here was read / mutate / publish / credential, declared in tools.ts and
 * consulted by nothing: no production caller, and one of its entries named a tool that does not
 * exist. This replaces it, and the policy gate now reads it.
 *
 * The distinction that matters to a person being asked for consent is not "does it write". An
 * agent rewriting its own notes, running a build, editing a file in its own box writes constantly
 * and should never interrupt anybody. What deserves a person's attention is an action that reaches
 * past the box and the person who asked — a message to somebody else, a change in an outside
 * service, a file uploaded somewhere — or one that touches authority or cannot be undone. So:
 *
 * - `observe` — looks, changes nothing.
 * - `self` — changes the box, the agent's own records, or the board; or talks to the person who
 *   asked. Reversible by the people involved.
 * - `reach` — acts past the box on something other than the requester: an outside service, a
 *   web page's upload, a tool we cannot see into.
 * - `spend` — commits money. No built-in tool does this on its own; a payment in a browser is
 *   caught per call as `irreversible` by the box (INV-401).
 * - `credential` — touches a secret, runs on the person's own machine, or changes who can act.
 * - `irreversible` — never declared per tool: the box found that *this call* would pay, publish,
 *   delete or authorise, and the host marks the request.
 * - `run-later` — never declared per tool either: this call writes a file that something else runs
 *   afterwards under somebody else's authority — a git hook, a CI workflow, a package script, a
 *   shell startup file (run-later-paths.ts, INV-1861). It asks whatever the tier gate's mode, as a
 *   write on the person's own machine does; an operator's allow rule lifts it for a project.
 *
 * Clicks and typing in a browser page are `self` on purpose. Most of them navigate, and a gate that
 * counted every click would bury the few that matter; the box's deterministic irreversible check is
 * what picks those out, per call.
 *
 * The verb phrase is ours, never the agent's or a skill's: it goes on the consent card above the
 * verbatim action, and a card whose wording the asking party could write is the injection surface
 * the verbatim rule exists to close.
 */
import { MCP_SEPARATOR } from "./mcp.ts";
import { engineToolNames } from "./engine-tools.ts";

export type SideEffectTier = "observe" | "self" | "reach" | "spend" | "credential" | "irreversible" | "run-later";

export interface SideEffect {
  tier: SideEffectTier;
  /** What the call does, as a short phrase for the consent card. Host-written only. */
  action?: string;
}

const DECLARED: Record<string, SideEffect & { mixed?: boolean; readActions?: readonly string[]; external?: boolean; routineDefault?: boolean; explore?: true }> = {
  // Looks.
  FindMcpTool: { explore: true, tier: "observe" },
  read_file: { explore: true, routineDefault: true, tier: "observe" },
  list_dir: { explore: true, routineDefault: true, tier: "observe" },
  Teammates: { explore: true, tier: "observe" },
  Jobs: { tier: "self", mixed: true, readActions: ["list", "duty"] },
  ReadHistory: { explore: true, tier: "observe" }, SearchHistory: { explore: true, tier: "observe" }, // every conversation it may read (INV-1751)
  ReadKept: { explore: true, tier: "observe" },
  OtherThreads: { tier: "observe" },
  Recall: { explore: true, tier: "observe" },
  WebFetch: { explore: true, external: true, tier: "observe" },
  PoppyDiscover: { explore: true, external: true, tier: "observe" },
  // Decided per call by its method, like connector_request (sideEffectOf); this is the default.
  PoppyRequest: { mixed: true, tier: "reach", action: "send a signed request to a company" },
  PoppyStatus: { explore: true, external: true, tier: "observe" },
  // A message the agent wrote, sent to a company's own agent: past the box, to somebody else.
  PoppyConverse: { tier: "reach", action: "send a message to a company's agent" },
  WebSearch: { explore: true, external: true, tier: "observe" },
  ReadFeishuDoc: { explore: true, external: true, tier: "observe" },
  WaitForControl: { tier: "observe", mixed: true },
  // Ends the turn with nothing delivered; the reason goes in the record (INV-775).
  NothingToSay: { routineDefault: true, tier: "observe" },
  browser_pages: { external: true, tier: "self", mixed: true, readActions: ["list"] },
  browser_snapshot: { explore: true, external: true, tier: "observe" },
  browser_verify_write: { external: true, tier: "observe" },
  RunOperation: { tier: "reach", action: "replay a taught browser operation" },
  browser_read: { explore: true, external: true, tier: "observe" },
  browser_scroll: { external: true, tier: "self", mixed: true },
  browser_wait_for: { explore: true, external: true, tier: "observe" },

  // The box, the agent's own records, the board, the team, and the person who asked.
  bash: { external: true, tier: "self" },
  edit_file: { tier: "self" },
  write_file: { tier: "self" },
  computer: { external: true, tier: "self" },
  browser_open: { external: true, tier: "self" },
  browser_act: { external: true, tier: "self" },
  Fork: { tier: "self" },
  // The fan-out itself is the agent's own work; a large one asks the person through its own gate.
  Orchestrate: { tier: "self" },
  Delegate: { external: true, tier: "self" },
  SetPlan: { tier: "self" },
  Checkpoint: { tier: "self" },
  ReportRoutineOutcome: { routineDefault: true, tier: "self" },
  SendRoutineMessage: { tier: "reach" },
  SetTodos: { tier: "self" },
  ClaimWork: { tier: "self" },
  RememberFact: { tier: "self" },
  // Only proposes: the item is held until an Admin approves it, and nobody reads it before (INV-1729).
  Promote: { tier: "self" },
  // Installs, merges, or reverts organisation shared skills inside the agent's own writable skills dir (INV-3410).
  OrgSkills: { tier: "self", mixed: true, readActions: ["list", "inspect"] },
  TaskProgress: { tier: "self" },
  Tasks: { tier: "self" },
  // Copies a file off the box onto the task's record and, in a chat, into the outbox for the person who asked (INV-1663).
  DeliverFile: { external: true, tier: "self" },
  // Records the member's own desktop and keeps the report beside the board (INV-1925).
  Verify: { tier: "self" },
  HandBack: { tier: "self" },
  // Reading the goal or growing its checklist changes the board, which is the agent's own work.
  Goal: { tier: "self" },
  NoteSiteLearning: { tier: "self" },
  // Unverify only takes trust away; retract and supersede mark their own call irreversible, so the person says yes first (INV-1730).
  CorrectOrgKnowledge: { tier: "self" },
  // Only drafts: nothing leaves until a person approves it on its own consent record (INV-1739).
  Outbox: { tier: "self" },
  SendToAgent: { tier: "self" },
  AskUser: { tier: "self" },
  AskSecret: { tier: "self" },
  HandOverDesktop: { tier: "self" },
  ShowUI: { tier: "self" },
  // Answers and resolves a comment on the agent's own work, where the person left it (INV-3346).
  Comments: { tier: "self" },
  // One thing said to the person this turn is for, where they already are (INV-1853): no evidence that anything was sent anywhere else.
  Tell: { tier: "self" }, Reminder: { tier: "self" }, // a note to itself for later (INV-1878): what its turn then sends is gated as that turn's
  // Staged only; nothing is shared until the person publishes it from the card.
  PackTemplate: { tier: "self" },
  // Deletes the person's own copies, at their request. Its gate is its own two-turn protocol — a plan,
  // the person's answer, a confirm in a later turn (forget.ts) — not a card: the card would ask the
  // same person the same question twice.
  Forget: { tier: "self" },

  // Past the box.
  browser_upload: { tier: "reach", action: "upload a file from the box to a web page" },
  // The service owns resource visibility. Omitting recipients cannot establish privacy.
  FeishuWrite: { external: true, tier: "reach", mixed: true, action: "change a resource in Feishu" },
  DingTalkWrite: { external: true, tier: "reach", action: "change a resource in DingTalk" },

  // Authority.
  RunOnHost: { tier: "credential", action: "run a command on the person's own machine" },
  // This computer (INV-2394): reading a connected folder is a read; a copy out and a command ask by themselves (local-consent.ts).
  local_files: { tier: "self", mixed: true, readActions: ["list", "read"] },
  local_copy: { external: true, tier: "self", action: "copy a file between this computer and the sandbox" },
  local_run: { tier: "credential", action: "run a command on this computer" },
  browser_fill_secret: { tier: "credential", action: "type a stored secret into a web page" },
  CreateAgent: { tier: "credential", action: "create a new agent with its own tools" },
  UpdateAgent: { tier: "credential", action: "change an agent's tools or instructions" },
};

/** Reading a remote URL can transmit data. Consent tier and network access are independent. */
export function routineExternal(name: string): boolean {
  const entry = Object.hasOwn(DECLARED, name) ? DECLARED[name] : undefined;
  return !entry || !!entry.external || entry.tier === "reach" || entry.tier === "credential" || entry.tier === "irreversible";
}

/** Only a fixed declaration can be a floor for every call. A sample input cannot prove that. */
export function fixedToolTier(name: string): SideEffectTier | undefined {
  const entry = Object.hasOwn(DECLARED, name) ? DECLARED[name] : undefined;
  return entry?.mixed ? undefined : entry?.tier;
}

export function routineReadDefaults(): string[] {
  return declaredTools().filter(name => DECLARED[name]?.routineDefault);
}

/** A tool-level scope must cover every input, including actions such as Jobs.kill. */
export function routineReadTool(name: string): boolean {
  const capability = DECLARED[name];
  return name === "ReportRoutineOutcome" || name === "Checkpoint" ||
    (capability?.tier === "observe" && !capability.mixed);
}

/** A read-only worker only gets opted-in observations. Method-scoped tools
 * must also pass the same effect check on their actual arguments at dispatch. */
export function exploreAllows(name: string, input: Record<string, unknown> = {}): boolean {
  if (name === "connector_request" || name === "PoppyRequest") return sideEffectOf(name, input).tier === "observe";
  const entry = Object.hasOwn(DECLARED, name) ? DECLARED[name] : undefined;
  return entry?.explore === true && entry.tier === "observe" && !entry.mixed;
}

/** Every tool this file declares, for the guard that holds it to the real tool list. */
export function declaredTools(): readonly string[] {
  return Object.keys(DECLARED);
}

/**
 * The effect of one call. Per call rather than per tool where the input decides: a GET through a
 * connector reads, anything else through it changes the outside service.
 */
export function sideEffectOf(tool: string, input: Record<string, unknown> = {}): SideEffect {
  if (tool === "connector_request") {
    const method = String(input.method ?? "GET").toUpperCase();
    const connector = String(input.connector ?? "a connected service");
    if (method === "GET" || method === "HEAD") return { tier: "observe" };
    return { tier: "reach", action: `change something in ${connector} as the person who connected it` };
  }
  if (tool === "PoppyRequest") {
    // A signed request to a company: reading a page or an API is looking; anything else acts there.
    const method = String(input.method ?? "GET").toUpperCase();
    const host = (() => { try { return new URL(String(input.url ?? "")).hostname; } catch { return "a company"; } })();
    if (method === "GET" || method === "HEAD") return { tier: "observe" };
    return { tier: "reach", action: `send a signed request that changes something at ${host}` };
  }
  if (tool === "FeishuWrite" || tool === "DingTalkWrite") {
    if (tool === "FeishuWrite" && input.action === "bitable_search") return { tier: "self" };
    const others = (key: string) => Array.isArray(input[key]) && (input[key] as unknown[]).some(item => typeof item === "string" && item.trim() !== "");
    const service = tool === "FeishuWrite" ? "Feishu" : "DingTalk";
    if (input.action === "doc_create" && tool === "FeishuWrite" && others("share_with")) return { tier: "reach", action: `share a ${service} document with other people` };
    if (input.action === "calendar_event" && others("attendees")) return { tier: "reach", action: `invite other people to a ${service} event` };
    if (input.action === "task_create" && tool === "FeishuWrite" && others("assignees")) return { tier: "reach", action: `assign a ${service} task to someone else` };
  }
  const declared = DECLARED[tool];
  if (declared !== undefined) {
    // Only explicitly observational variants are safe to interrupt. New
    // actions inherit the tool's effect. Jobs.wait also consumes a receipt.
    if (typeof input.action === "string" && declared.readActions?.includes(input.action)) return { tier: "observe" };
    const { tier, action } = declared;
    return action === undefined ? { tier } : { tier, action };
  }
  // A delegated engine's own tool, as the MCP face names what it does not map: read by what it
  // maps to here, so an engine reading a file is not counted as reaching outside. Unmapped, it is
  // an engine tool we cannot see into, which is `reach` like any other.
  if (tool.startsWith("engine:")) {
    const ours = engineToolNames(tool.slice("engine:".length));
    if (ours !== undefined) {
      const tiers = ours.map(name => sideEffectOf(name).tier);
      return { tier: RANK.find(tier => tiers.includes(tier)) ?? "reach" };
    }
    return { tier: "reach", action: `let a delegated engine run its ${tool.slice("engine:".length)} tool` };
  }
  // A tool from a server or an extension: we cannot see what it does, so it is assumed to leave
  // the box. Not `credential` — that would make every MCP read ask — and never `observe`, because
  // assuming a tool is harmless is how a harmless-looking one gets to act.
  const separator = tool.indexOf(MCP_SEPARATOR);
  if (separator > 0) {
    const server = tool.slice(0, separator);
    const name = tool.slice(separator + MCP_SEPARATOR.length);
    return { tier: "reach", action: `call ${name} on ${server}, a service outside the box` };
  }
  return { tier: "reach" };
}

/** Most-reaching first: a call that maps to several tools is as far-reaching as the furthest. */
const RANK: readonly SideEffectTier[] = ["irreversible", "credential", "spend", "reach", "self", "observe"];

/** The tiers a person would be asked about, once the gate enforces. */
export function tierAsks(tier: SideEffectTier): boolean {
  return tier === "reach" || tier === "spend" || tier === "credential" || tier === "irreversible";
}

/**
 * Whether the tier gate only records what it would have asked (`shadow`, the default), actually
 * asks (`enforce`), or does neither (`off`). Read when the gate is built, after config.json's env
 * has landed — the same reason `defaultLimits` reads its variables late.
 */
export type TierGateMode = "off" | "shadow" | "enforce";

export function tierGateMode(env: NodeJS.ProcessEnv = process.env): TierGateMode {
  const raw = (env.AGENTBOX_TIER_GATE ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "0") return "off";
  if (raw === "enforce") return "enforce";
  return "shadow";
}
