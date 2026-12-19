/**
 * An agent in its sandbox using this computer (本机): reading its connected folders, running a
 * command in one (INV-2394, docs/96 §10). Copying is local-copy.ts.
 *
 * Every call is decided here, in this order, before anything reaches the daemon:
 *
 *   1. `localAccess` (local-access.ts) — the switch, online, a routine, this agent's folders, the
 *      credential files, read-only. A path the agent names is trusted for nothing beyond it.
 *   2. The policy gate, once, with what was decided: a read passes like any read (an operator's rule
 *      may still ask or refuse); a command carries a `LocalAsk`, so it asks unless a standing rule
 *      for this agent and folder covers it (local-consent.ts).
 *   3. The daemon, confined to this agent's folders for this call (`roots`), under the OS sandbox,
 *      with the minimal environment and only the allowed sites.
 *
 * The gate is asked here rather than by dispatch because what it is asked about — which folder, what
 * the card shows — is only known after step 1, and a card for a call step 1 refuses would ask the
 * person about something that cannot happen.
 */

import { hasFullAccess } from "./tool-permissions.ts";
import { commandPrefix } from "./command-prefix.ts";
import { hostRunOutcome, hostSecretsFor, runOnHostTool } from "./host-run-tool.ts";
import { isSecretPath, localAccess } from "./local-access.ts";
import { absolute, daemonOf, localGate, refusedOutcome } from "./local-common.ts";
import type { LocalAsk } from "./local-consent.ts";
import { localCopyTool } from "./local-copy.ts";
import { noteRoutineRefusal } from "./local-routine.ts";
import { foldersOf, type LocalReach, offersLocal } from "./local-reach.ts";
import { LOCAL_COPY, LOCAL_FILES, LOCAL_RUN, LOCAL_TOOLS, RUN_ON_HOST } from "./local-tool-names.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

/** What `localTool` needs from tools.ts that tools.ts keeps: the box an agent is in, and the call token. */
export interface LocalCallParts {
  box: { id: string; name: string } | undefined;
  call?: string;
  /** What the old door says when it is not there. */
  unavailable: string;
}

/** A command's wall clock: RunOnHost's default; the daemon's own ceiling is ten minutes. */
const RUN_TIMEOUT_MS = 300_000;
/** Output the agent is shown, as RunOnHost kept. */
const RUN_OUTPUT_CHARS = 200_000;

/** Whether this call is one of this computer's, answered by `localTool` rather than the switch in tools.ts. */
export function isLocalCall(name: string): boolean {
  return LOCAL_TOOLS.has(name) || name === RUN_ON_HOST;
}

const SIZE = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

async function filesTool(context: ToolContext, reach: LocalReach, input: Record<string, unknown>): Promise<ToolOutcome> {
  const action = String(input.action ?? "");
  if (action === "ask") return askForFolder(context, reach, input);
  const path = absolute(input.path);
  if (path === undefined) return { text: "`path` must be an absolute path inside a connected folder.", isError: true };
  const verdict = localAccess(reach.state(), { agentId: context.agent.id, path, kind: "read", online: reach.online() });
  if (!verdict.ok) return refusedOutcome(verdict);
  const refused = localGate(context, LOCAL_FILES, { action, path });
  if (refused !== undefined) return refused;
  const daemon = daemonOf(reach);
  if (!("listDir" in daemon)) return daemon;
  try {
    if (action === "list") {
      const listing = await daemon.listDir(path);
      const skipped = listing.entries.filter(entry => isSecretPath(`${path}/${entry.name}`)).map(entry => entry.name);
      const lines = listing.entries
        .filter(entry => !skipped.includes(entry.name))
        .map(entry => (entry.type === "directory" ? `${entry.name}/` : entry.type === "symlink" ? `${entry.name} (link)` : `${entry.name}  ${SIZE(entry.size)}`));
      const note = skipped.length > 0 ? `\n\nSkipped ${skipped.join(", ")}: credential files are not read in connected folders.` : "";
      return { text: `${path} (${verdict.grant.mode === "rw" ? "can change" : "read-only"}):\n${lines.join("\n") || "(empty)"}${note}` };
    }
    if (action === "read") {
      const range = { ...(typeof input.start_line === "number" ? { startLine: input.start_line } : {}), ...(typeof input.end_line === "number" ? { endLine: input.end_line } : {}) };
      const file = await daemon.readFile(path, range);
      if (file.content.includes("\u0000")) return { text: `${path} is not a text file. Copy it into your sandbox with local_copy to work on it.`, isError: true };
      const shown = file.truncated ? `\n\n(${file.total_lines} lines in all; ask for start_line/end_line to read more.)` : "";
      return { text: `${file.content}${shown}` };
    }
    return { text: "`action` is list, read or ask.", isError: true };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}

/** The card above the composer asking the person to connect a folder (prototype B): only they can, in the app on this computer. */
function askForFolder(context: ToolContext, reach: LocalReach, input: Record<string, unknown>): ToolOutcome {
  const why = typeof input.why === "string" ? input.why.trim().slice(0, 300) : "";
  if (why === "") return { text: "Say in `why` what you need the folder for; the person reads it on the card.", isError: true };
  if (reach.ask === undefined) return { text: "Refused: the person can connect a folder only in the LumenBox app on this computer; ask them in your reply.", isError: true, outcome: "refused" };
  const near = absolute(input.path);
  reach.ask({ agentId: context.agent.id, why, ...(near !== undefined ? { near } : {}), ...(context.conversation !== undefined ? { conversation: context.conversation } : {}) });
  return { text: "Asked: the person sees a card to choose a folder. Wait for their answer; the folder appears in your list when they connect it. Do not ask again." };
}

async function runTool(context: ToolContext, reach: LocalReach, input: Record<string, unknown>, parts: LocalCallParts): Promise<ToolOutcome> {
  const command = String(input.command ?? "").trim();
  if (command === "") return { text: "`command` is required.", isError: true };
  const state = reach.state();
  const folders = foldersOf(state, context.agent.id);
  const named = absolute(input.in);
  if (input.in !== undefined && named === undefined) return { text: "`in` must be an absolute path inside a connected folder.", isError: true };
  const cwd = named ?? (folders.find(folder => folder.mode === "rw") ?? folders[0])?.path;
  if (cwd === undefined) return refusedOutcome({ ok: false, code: "outside", reason: "No folder on this computer is connected for you." });
  // An agent with full access runs commands here in its routines too, still only in its connected folders.
  const unattended = context.unattended === true && !hasFullAccess(context.agent.profile.toolPermissions);
  const verdict = localAccess(state, { agentId: context.agent.id, path: cwd, kind: "run", online: reach.online(), unattended });
  if (!verdict.ok && verdict.code === "routine" && context.turnId !== undefined) noteRoutineRefusal(context.turnId, command);
  if (!verdict.ok) return refusedOutcome(verdict);
  const prefix = commandPrefix(command);
  const ask: LocalAsk = {
    kind: "run", folder: verdict.grant.path, command, cwd,
    reads: folders.map(folder => folder.path), writes: folders.filter(folder => folder.mode === "rw").map(folder => folder.path), hosts: [...reach.hosts()],
    ...(reach.computerName() !== undefined ? { computer: reach.computerName()! } : {}), ...(prefix !== undefined ? { prefix } : {}),
  };
  const refused = localGate(context, LOCAL_RUN, { command, ...(input.why !== undefined ? { why: input.why } : {}) }, ask);
  if (refused !== undefined) return refused;
  const daemon = daemonOf(reach);
  if (!("exec" in daemon)) return daemon;
  const secrets = hostSecretsFor(context, input.secrets, command, parts.box);
  let erased: string[] = [];
  try {
    const result = await daemon
      .exec(command, {
        cwd, timeoutMs: RUN_TIMEOUT_MS, actor: `agent:${context.agent.id}`, ...(parts.call !== undefined ? { call: parts.call } : {}), env: secrets.env,
        roots: folders.map(folder => ({ path: folder.path, mode: folder.mode })), // this agent's folders and no one else's
      })
      .finally(() => { erased = secrets.finish().erased; });
    const clip = (text: string) => (text.length > RUN_OUTPUT_CHARS ? text.slice(0, RUN_OUTPUT_CHARS) : text);
    const dropped = Math.max(0, result.stdout.length - RUN_OUTPUT_CHARS) + Math.max(0, result.stderr.length - RUN_OUTPUT_CHARS);
    return hostRunOutcome(command, { stdout: clip(result.stdout), stderr: clip(result.stderr), code: result.exit_code, timedOut: result.timed_out, truncatedBytes: dropped }, secrets, erased, `on this computer in ${cwd}`);
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}

/**
 * This computer's tools, and the old door. Never in a fork: dispatch fences them first (docs/32 §2).
 * `RunOnHost` from an agent with a folder here is `local_run`; from one without, the operator's runner.
 */
export async function localTool(name: string, input: Record<string, unknown>, context: ToolContext, parts: LocalCallParts): Promise<ToolOutcome> {
  const reach = context.local;
  const mine = offersLocal(reach, context.agent.id);
  if (name === RUN_ON_HOST && (reach === undefined || mine.length === 0)) {
    const refused = localGate(context, RUN_ON_HOST, input);
    return refused ?? runOnHostTool(context, input, parts.unavailable, parts.call, parts.box);
  }
  if (reach === undefined) return { text: `${name} is not available: nothing on this computer is reachable from here.`, isError: true, unavailable: name };
  if (mine.length === 0 && reach.state().enabled) return { text: "Refused: no folder on this computer is connected for you. Only the person can connect one, in the LumenBox app on this computer.", isError: true, outcome: "refused" };
  if (name === LOCAL_FILES) return filesTool(context, reach, input);
  if (name === LOCAL_COPY) return localCopyTool(context, reach, input);
  return runTool(context, reach, input, parts);
}
