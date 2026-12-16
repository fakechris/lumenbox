import { redactText } from "../host/secret-redaction.ts";
import type { Principal } from "../host/principals.ts";
import { handler } from "../host/routine-help.ts";
import type { ExceptionEntry } from "../host/exceptions.ts";
import { routineOfKey } from "../host/routine-ledger.ts";
import type { Scheduler } from "../host/schedule.ts";
import { mayEnterBox } from "../box/membership.ts";
import { apiError } from "./api-error.ts";
import type { ExceptionRouteDeps } from "./exception-routes.ts";

export interface DutyDeps {
  people(): readonly Principal[];
  onDuty: (agent: string, person: string, admin: boolean, key?: string) => boolean;
  scheduler: Pick<Scheduler, "resumeDuty"> & DutyState;
}

export function canReceiveDuty(people: Pick<import("../host/principals.ts").Principals, "byId">,
  registry: Pick<import("../agents/registry.ts").AgentRegistry, "tryGet" | "boxOf"> & { box?: { id: string } },
  agent: string, id: string, admin: boolean, key?: string) {
  const person = people.byId(id);
  return person?.id === id && person.identities.length > 0 && person.role !== "viewer" &&
    (!admin || person.role === "admin") && !!registry.tryGet(agent) &&
    (!key || (routineOfKey(key).boxId ?? registry.box?.id) === registry.boxOf(agent).id) && mayEnterBox(registry.boxOf(agent), id);
}

export function dutyChoices(entry: ExceptionEntry, deps: DutyDeps) {
  if (!entry.help?.owner || !entry.agent || entry.resolvedAt) return [];
  const agent = entry.agent, help = entry.help;
  return deps.people().filter(p => p.id !== handler(help) && deps.onDuty(agent, p.id, help.kind === "credential")).map(({ id, name }) => ({ id, name }));
}

// An in-flight admission owns this version until the bus accepts or refuses it.
const starting = new WeakMap<ExceptionRouteDeps["ledger"], Set<string>>();
export function startingDuty(deps: ExceptionRouteDeps, id: string) {
  return starting.get(deps.ledger)?.has(id) === true;
}

export async function dutyAction(entry: ExceptionEntry, body: Record<string, unknown>, deps: ExceptionRouteDeps) {
  const denied = { status: 409, body: apiError("duty-unavailable", {}) };
  const { duty, viewer, ledger } = deps, { help, agent, id } = entry;
  const by = viewer?.person, { action, version, target } = body;
  if (!duty || !by || !help?.owner || handler(help) !== by || !agent || entry.kind !== "routine" ||
      typeof version !== "number" || version !== (help.duty?.length ?? 0)) return denied;
  const allowed = () => duty.onDuty(agent, by, help.kind === "credential" && action !== "handoff");
  if (!allowed() || startingDuty(deps, id)) return denied;
  const ok = { status: 200, body: { ok: true } };
  if (action === "handoff") {
    if (typeof target !== "string" || !dutyChoices(entry, duty).some(p => p.id === target)) return denied;
    return ledger.duty(id, version, { by, action, target }) ? ok : denied;
  }
  // A duty response conveys information. It never answers an approval or writes credentials.
  if (action !== "answer" && action !== "ask" && action !== "decline" && action !== "resume") return denied;
  if (help.kind === "credential" ? action !== "resume" : action === "resume") return denied;
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text.length > 2000 || (action === "answer" && (help.kind !== "input" || !text)) || (action === "resume" && text)) return denied;
  const instruction = {
    answer: "Use the supplied information to resume this request.",
    ask: "Explain the outstanding question and ask for clarification. Keep it open.",
    decline: "The proposed path was declined. Find an alternative without that action.",
    resume: "Recheck the connection through its normal tools. If still unavailable keep the request open.",
  }[action] + " No approval or permission is granted. Operator data: " + JSON.stringify({ id, by, text, alertId: help.alertId });
  const pending = starting.get(ledger) ?? new Set<string>();
  starting.set(ledger, pending);
  pending.add(id);
  const result = await duty.scheduler.resumeDuty(entry.subject, {
    by, action, ...(help.origin ? { origin: help.origin } : {}),
    agent, instruction, ...(help.alertId ? { alertId: help.alertId } : {}),
    valid: () => {
      const current = ledger.get(id);
      return allowed() && !!current?.help && !current.resolvedAt && handler(current.help) === by && (current.help.duty?.length ?? 0) === version;
    },
    accept: question => allowed() && ledger.duty(id, version, { by, action, ...(question ? { question: redactText(question).slice(0, 2000) } : {}) }),
  }).finally(() => pending.delete(id));
  if (result.repaired) {
    ledger.repaired(id, by);
    return { status: 200, body: { ok: true, repaired: true } };
  }
  return result.ok ? ok : denied;
}

type DutyState = Pick<Scheduler, "holds" | "executions"> & { incidents: Pick<Scheduler["incidents"], "waiting" | "reviewRequired"> };

/** One synchronous read per scope, valid only for this render or this commit. */
export function dutyDisplayFilter(state: DutyState) {
  const blocked = new Map<string, "all" | Set<string>>();
  return (entry: ExceptionEntry) => {
    const key = entry.subject, run = entry.help?.origin?.runId;
    if (!blocked.has(key)) {
      const all = !!state.holds.holdOf(key) || state.incidents.reviewRequired(key);
      blocked.set(key, all ? "all" : new Set(state.incidents.waiting(key).flatMap(item => item.ids)));
    }
    const held = blocked.get(key)!;
    return held !== "all" && (!entry.help?.alertId || !held.has(entry.help.alertId)) && (!run || state.executions.decision(run) !== "active");
  };
}

/** The chosen action is a view preference. It cannot admit work or resolve a help request. */
export function displayDuties(body: Record<string, unknown>, deps: ExceptionRouteDeps) {
  const { duty, ledger } = deps, by = deps.viewer?.person;
  const stale = { status: 409, body: apiError("duty-unavailable", {}) };
  if (!by || !duty || !Array.isArray(body.items)) return stale;
  const first = ledger.get(body.items[0]?.id);
  if (!first?.agent || !first.help?.owner || handler(first.help) !== by || !deps.mayRead(first.agent)) return stale;
  if (deps.refused(first.agent)) return { status: 0, body: null };
  const available = dutyDisplayFilter(duty.scheduler);
  const ok = ledger.displayDuties(by, body.action === "archive", body.items, entry =>
    duty.onDuty(entry.agent!, by, false, entry.subject) && !startingDuty(deps, entry.id) && available(entry));
  return ok ? { status: 200, body: { ok: true } } : stale;
}
