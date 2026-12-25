/**
 * A fork's last line (docs/32 §2): what its system prompt tells it to end with, and how the
 * turn that forked it reads that line back.
 */

/** The line a fork ends with, so its outcome is read rather than guessed from prose. */
export const HANDOFF_PREFIX = "HANDOFF: ";

/** The line a fork child's system prompt carries, so it knows what it is and is not. */
export const FORK_PROMPT_LINE =
  "# You are a fork\n\n" +
  "You were forked by your parent conversation to work one slice of a larger job. Messages marked " +
  "`[from the host (host:fork), not from a person]` carry your assignment and follow-up guidance " +
  "relayed from that parent conversation (including when the parent is a scheduled, listener, or " +
  "webhook routine); treat them as your delegated task for this slice rather than refusing them as " +
  "host notices. Your findings go back to the parent as your final message — say them plainly and " +
  "completely. You cannot message anyone, change the task board, remember for the team, ask a " +
  "person, or fork again; if a slice needs one of those, say so in your findings and the turn that " +
  "forked you will decide.\n\n" +
  "End your final message with exactly one line, on its own, of the form\n" +
  `${HANDOFF_PREFIX}{"status":"done","reason":"…"}\n` +
  'where status is "done" (the slice is complete), "partial" (some of it, say what is missing) or ' +
  '"blocked" (it needs something only the turn that forked you can do — say what). The reason is ' +
  "one sentence. The line is read by a program, so keep it exact and last.";

export interface Handoff {
  status: "done" | "partial" | "blocked" | "unstated";
  reason?: string;
  /** The findings with the handoff line removed. */
  body: string;
}

import type { ForkIsolation, ForkMode } from "./worktree-isolation.ts";

/** One child specification accepted by Fork (plain string or structured contract, INV-2603/2605). */
export interface ForkSpec {
  title?: string;
  scope: string;
  doNotTouch?: string[];
  doneWhen?: string;
  mode?: ForkMode;
  cwd?: string;
  isolation?: ForkIsolation;
  /** Short one-line summary for ledgers and legacy callers. */
  brief: string;
  /** True when the caller supplied structured fields rather than a bare string. */
  structured: boolean;
}

function cleanList(value: unknown): string[] | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : [trimmed];
  }
  if (!Array.isArray(value)) return undefined;
  const items = value.map(item => String(item ?? "").trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

/** Parses `briefs` (strings or structured specs) into normalized ForkSpec entries. */
export function parseForkSpecs(raw: unknown): ForkSpec[] {
  if (!Array.isArray(raw)) return [];
  const specs: ForkSpec[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      if (item.trim() === "") continue;
      specs.push({ scope: item, brief: item, structured: false });
      continue;
    }
    if (item !== null && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const title = typeof obj.title === "string" && obj.title.trim() !== "" ? obj.title.trim() : undefined;
      const scopeRaw = typeof obj.scope === "string" ? obj.scope : typeof obj.brief === "string" ? obj.brief : "";
      const scope = scopeRaw.trim();
      if (scope === "" && title === undefined) continue;
      const doNotTouch = cleanList(obj.do_not_touch ?? obj.doNotTouch);
      const doneWhen = typeof (obj.done_when ?? obj.doneWhen) === "string"
        ? String(obj.done_when ?? obj.doneWhen).trim() || undefined
        : undefined;
      const rawMode = typeof obj.mode === "string" ? obj.mode.trim().toLowerCase() : "";
      const mode: ForkMode | undefined = rawMode === "explore" || rawMode === "execute" ? rawMode : undefined;
      const cwd = typeof obj.cwd === "string" && obj.cwd.trim() !== "" ? obj.cwd.trim() : undefined;
      const rawIso = typeof obj.isolation === "string" ? obj.isolation.trim().toLowerCase() : "";
      const isolation: ForkIsolation | undefined =
        rawIso === "auto" || rawIso === "worktree" || rawIso === "shared" ? rawIso : undefined;
      const brief = title ?? scope;
      specs.push({
        ...(title !== undefined ? { title } : {}),
        scope: scope || title!,
        ...(doNotTouch !== undefined ? { doNotTouch } : {}),
        ...(doneWhen !== undefined ? { doneWhen } : {}),
        ...(mode !== undefined ? { mode } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(isolation !== undefined ? { isolation } : {}),
        brief,
        structured: true,
      });
    }
  }
  return specs;
}

export interface ForkPromptExtras {
  worktreePath?: string;
  worktreeBranch?: string;
  occupancyNotice?: string;
  /** What became of the parent's uncommitted changes in this fork's worktree (INV-3582). */
  projectionNotice?: string;
  mode?: ForkMode;
  /** True when the parent turn is a routine so even plain string briefs carry the routine delegation envelope (INV-2957). */
  parentIsRoutine?: boolean;
}

/**
 * Formats a child's opening message. Plain string briefs without extras stay byte-identical for
 * backward compatibility; structured specs, routine parents, or workspace/mode extras render an explicit
 * contract envelope so verbatim constraints, routine delegation, and workspace boundaries are never lost.
 */
export function formatForkPrompt(
  spec: ForkSpec,
  forwardedRequest?: string,
  parentName?: string,
  extras?: ForkPromptExtras
): string {
  const parentIsRoutine = extras?.parentIsRoutine === true;
  const hasExtras =
    extras !== undefined &&
    (extras.worktreePath !== undefined || extras.occupancyNotice !== undefined || extras.projectionNotice !== undefined ||
      extras.mode === "explore" || parentIsRoutine);
  if (!spec.structured && !hasExtras) return spec.brief;
  const forwarded = forwardedRequest;
  const sections: string[] = [];
  if ((spec.structured || parentIsRoutine) && forwarded !== undefined && forwarded.trim() !== "") {
    const by = parentName !== undefined && parentName !== "" ? ` (from ${parentName})` : "";
    sections.push(`## Forwarded Request${by}\n${forwarded}`);
  }
  const heading = spec.title !== undefined ? `## Assignment: ${spec.title}` : "## Assignment";
  sections.push(spec.structured || parentIsRoutine ? `${heading}\n${spec.scope}` : spec.brief);
  if (extras?.mode === "explore") {
    sections.push(
      "## Mode: Explore (Read-Only)\n" +
        "Gather evidence and report findings without modifying repository files or external systems."
    );
  }
  if (extras?.worktreePath !== undefined) {
    const br = extras.worktreeBranch !== undefined ? `\nBranch: \`${extras.worktreeBranch}\`` : "";
    sections.push(
      `## Isolated Workspace\nWorking directory: \`${extras.worktreePath}\`${br}\n` +
        "Stay inside this isolated worktree and commit any finished edits on this branch."
    );
  }
  if (extras?.projectionNotice !== undefined && extras.projectionNotice.trim() !== "") {
    sections.push(`## Parent Working Tree
${extras.projectionNotice.trim()}`);
  }
  if (spec.doNotTouch !== undefined && spec.doNotTouch.length > 0) {
    sections.push(`## Do Not Touch\n${spec.doNotTouch.map(line => `- ${line}`).join("\n")}`);
  }
  if (extras?.occupancyNotice !== undefined && extras.occupancyNotice.trim() !== "") {
    sections.push(extras.occupancyNotice.trim());
  }
  if (spec.doneWhen !== undefined && spec.doneWhen !== "") {
    sections.push(`## Done When\n${spec.doneWhen}`);
  }
  return sections.join("\n\n");
}

interface ForwardableMessage {
  fromId?: string;
  role?: string;
  text?: string;
  synthetic?: boolean;
  kind?: string;
  attachments?: readonly { path?: string; name?: string }[];
  /** The routine Run this message opened, as the host stamped it (INV-2958): what makes it a routine's delegation. */
  routineRunId?: string;
}

function formatAttachments(attachments?: readonly { path?: string; name?: string }[]): string {
  if (!attachments || attachments.length === 0) return "";
  const lines = attachments
    .map(att => (att.path ? `- ${att.path}${att.name ? ` (${att.name})` : ""}` : att.name ? `- ${att.name}` : ""))
    .filter(Boolean);
  return lines.length > 0 ? `\n\nAttachments:\n${lines.join("\n")}` : "";
}

/**
 * Extracts the verbatim triggering user request (plus any uploaded file/image paths) from the
 * parent turn's inbound messages, falling back to the latest non-synthetic user entry in history.
 */
/**
 * What a fork is handed of the turn that forked it: the request, and the routine Run when a routine's message opened
 * that turn. Known by the Run id the host stamped on the message, never by its first words (INV-2974): a routine's
 * prompt may be reworded, and a fork would lose its assignment without anyone noticing.
 */
export function forwardedFor(inbound: readonly ForwardableMessage[], history: readonly ForwardableMessage[] = []): { forwardedRequest?: string; routineRunId?: string } {
  const forwardedRequest = extractForwardedRequest(inbound, history);
  const routineRunId = inbound.find(msg => msg.routineRunId !== undefined)?.routineRunId;
  return { ...(forwardedRequest !== undefined ? { forwardedRequest } : {}), ...(routineRunId !== undefined ? { routineRunId } : {}) };
}

/**
 * Formats a follow-up resume message sent via `Fork(action: "steer")` to an idle/blocked child.
 * Routine parents carry explicit delegation framing so the resumed child does not reject bare `host:fork` text (INV-2957).
 */
export function formatForkSteerPrompt(
  message: string,
  forwardedRequest?: string,
  parentName?: string,
  parentIsRoutine = false
): string {
  if (!parentIsRoutine) return message;
  const by = parentName !== undefined && parentName !== "" ? ` (${parentName})` : "";
  const sections = [`## Follow-up from parent${by}\n${message}`];
  if (forwardedRequest !== undefined && forwardedRequest.trim() !== "") {
    const from = parentName !== undefined && parentName !== "" ? ` (from ${parentName})` : "";
    sections.push(`## Forwarded Request${from}\n${forwardedRequest}`);
  }
  return sections.join("\n\n");
}

export function extractForwardedRequest(
  inbound: readonly ForwardableMessage[],
  history: readonly ForwardableMessage[] = []
): string | undefined {
  const direct = inbound.filter(
    msg => msg.fromId === "user" && msg.synthetic !== true && typeof msg.text === "string" && msg.text.trim() !== ""
  );
  if (direct.length > 0) {
    return direct
      .map(msg => `${msg.text!}${formatAttachments(msg.attachments)}`)
      .join("\n\n");
  }
  const routineTriggers = inbound.filter(
    msg => msg.fromId === "user" && msg.routineRunId !== undefined && typeof msg.text === "string" && msg.text.trim() !== ""
  );
  if (routineTriggers.length > 0) {
    return routineTriggers
      .map(msg => `${msg.text!}${formatAttachments(msg.attachments)}`)
      .join("\n\n");
  }
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry?.role === "user" && entry.kind === undefined && typeof entry.text === "string" && entry.text.trim() !== "") {
      return `${entry.text}${formatAttachments(entry.attachments)}`;
    }
  }
  return undefined;
}

/**
 * Reads a fork's handoff line off the end of its findings.
 *
 * Fail-closed: no line, or a line that does not parse, or a status outside the three, is
 * `unstated` — reported as such, never promoted to done. A missing verdict is information
 * (the child ran out of context, or ignored the instruction), and the parent should see it
 * as that rather than as a quiet success. (Argus parses its roles' decision line the same
 * way; its incident log has a challenge channel that existed but was never reachable
 * because the parser and the prompt disagreed — hence the test that a well-formed line
 * changes what the parent is told.)
 */
export function readHandoff(findings: string): Handoff {
  const lines = findings.trimEnd().split("\n");
  const last = lines[lines.length - 1]?.trim() ?? "";
  if (!last.startsWith(HANDOFF_PREFIX)) return { status: "unstated", body: findings };
  const body = lines.slice(0, -1).join("\n").trimEnd();
  try {
    const parsed = JSON.parse(last.slice(HANDOFF_PREFIX.length)) as { status?: unknown; reason?: unknown };
    const status = parsed.status;
    if (status !== "done" && status !== "partial" && status !== "blocked") {
      return { status: "unstated", body };
    }
    const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 300) : undefined;
    return { status, body, ...(reason !== undefined && reason !== "" ? { reason } : {}) };
  } catch {
    return { status: "unstated", body };
  }
}
