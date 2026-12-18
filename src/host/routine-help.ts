import { createHash } from "node:crypto";
/** Only fixed host text can leave the installation. No model-provided secret, address or link. */
export const helpText = {
  credential: {
    en: "Missing credentials. Check Settings → Team → Secrets or connect the missing service. Never send credentials in chat. Resume the routine after setup.",
    zh: "缺少凭据。请在设置的团队密钥页补齐凭据，或连接缺失的服务，再恢复任务。请勿在聊天中发送凭据。",
  },
  risk: {
    en: "A serious risk needs review. Check the routine before continuing.",
    zh: "发现重大风险，请查看本次任务记录，确认后再继续。",
  },
  input: {
    en: "Only you can supply the missing information. Check the routine and provide the required input.",
    zh: "任务缺少只有你能提供的信息。请查看任务记录并补充。",
  },
};
export type HelpKind = keyof typeof helpText;
const helpCodes = new Set(Object.keys(helpText).map(kind => "help_" + kind));
export function isHelpCode(code?: string): boolean {
  return code !== undefined && helpCodes.has(code);
}
export type DutyAction = "handoff" | "ask" | "decline" | "answer" | "resume";
export type DutyEvent = { by: string; at: string; action: DutyAction; target?: string; question?: string };
export type HelpOrigin = { process?: string; runId?: string; channel?: "listener" | "webhook" };
/** `asked`: what the run said it needs (INV-3249), for the person who reads the request inside the installation. It never leaves it. */
export type RoutineHelp = { origin?: HelpOrigin; kind: HelpKind; owner?: string; alertId?: string; asked?: string; duty?: DutyEvent[] };

// The original owner remains part of the episode key. Shift changes only affect this request.
export function handler(help: RoutineHelp): string | undefined {
  return help.duty?.findLast(event => event.action === "handoff")?.target ?? help.owner;
}

export function isHelpKind(value: unknown): value is HelpKind {
  return typeof value === "string" && Object.hasOwn(helpText, value);
}

export function maySeeHelp(help: RoutineHelp | undefined, person?: string, admin = false): boolean {
  return help === undefined || (help.owner === undefined ? admin : handler(help) === person);
}

export type DutyResume = { by: string; action: DutyAction; origin?: HelpOrigin; agent: string; alertId?: string; instruction: string; valid?: () => boolean; accept: (question?: string) => boolean };

/** Release the HTTP request on durable admission, not when a long-running job finishes.
 * Clarification stays private and returns its text to the requester on the same episode. */
export function dutyAdmission(run: import("./routine-runs-live.ts").Run, duty: DutyResume) {
  let settled = false;
  let release: (value: boolean) => void;
  const admitted = new Promise<boolean>(resolve => { release = resolve; });
  const accept = (question?: string) => {
    if (settled) return false;
    const ok = duty.accept(question);
    settled = true;
    release(ok);
    return ok;
  };
  run.onAdmitted = () => {
    run.admitted = true;
    if (!run.clarifying) accept();
  };
  return { admitted, accept, refused: () => release(false) };
}

export function dutyAvailable(duty: DutyResume, agent: string, mode: string | undefined, running: boolean, done: (id: string) => boolean) {
  return duty.agent === agent && mode !== "off" && mode !== "observe" && !running && !(duty.alertId && done(duty.alertId));
}

/** Only the exact input associated with the original run. A nearby chat message may concern another alert. */
export function originalPrompt(entries: readonly unknown[], source: import("./routine-process.ts").RoutineOrigin) {
  for (const raw of entries) {
    const entry = raw as { role?: string; text?: string; causedBy?: string[] };
    if (entry?.role === "user" && entry.causedBy?.includes(source.messageId) && typeof entry.text === "string" &&
      createHash("sha256").update(entry.text).digest("hex") === source.inputDigest) return entry.text;
  }
  return undefined;
}

/** Exclude previous receipts, assignments, answers and any superseded guidance. */
export function originalTrigger(entries: readonly unknown[], source: import("./routine-process.ts").RoutineOrigin) {
  const input = originalPrompt(entries, source);
  const length = source.triggerLength;
  return input && length && length > 0 && length <= input.length ? input.slice(0, length) : undefined;
}

// The private receipt is for one shift, even when the same person takes the next shift back.
export function shiftNotice(id: string, help: RoutineHelp) {
  const count = help.duty?.filter(e => e.action === "handoff").length ?? 0;
  return count ? id + "." + count : id;
}
