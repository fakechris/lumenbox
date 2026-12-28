import { describeSchedule, parseSchedule } from "../host/schedule-time.ts";
import { routineEditor } from "./routine-switch.ts";
import { randomUUID } from "node:crypto";
import { publishBinding, readBinding, routineDefaultPath } from "../host/routine-default.ts";
import { loadConfig, saveConfig } from "../config.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import { bindingKey } from "../host/routine-model.ts";
import { routineKeyIn } from "../host/routine-ledger.ts";
import { chatModels } from "../host/chat-model.ts";
import { effectiveProviderFor } from "../host/provider.ts";
import { scheduleRows } from "./process-view.ts";
import { runLookup } from "./routine-runs-routes.ts";
import { knownRoutine } from "../host/skills-everywhere.ts";
import { apiError } from "./api-error.ts";
import { unrecorded } from "./admin-act.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";

type Access = { mayReadBox(id: string): boolean; mayReadAgent(id: string): boolean; canDrive(id: string): boolean };

/**
 * What the Automations page cannot list (INV-3579), of the sandboxes this person may read. Whether a file that cannot be
 * read has a timer is unknown, so each one is given and those the host knows as routines are marked. One that was read and
 * is not usable is given only when it is a known routine: the skills page has the rest.
 */
function unreadRoutines(host: Orchestrator, access: Access) {
  return host.registry.listBoxes().filter(box => access.mayReadBox(box.id)).flatMap(box =>
    (host.skillsFor(box.id).current().unread ?? []).flatMap(row => {
      const routine = row.slug !== undefined && knownRoutine(host, row.slug, box.id);
      return routine || row.why === "refused" ? [{ ...row, boxId: box.id, boxName: box.name, ...(routine ? { routine } : {}) }] : [];
    }));
}

/** *Run now* on the page. The routine's file may be there and unreadable: said to a person who may read its sandbox, to nobody else. */
export async function runByHand(host: Orchestrator, access: Access, body: Record<string, unknown>) {
  const { registry, scheduler } = host, home = registry.box.id;
  const slug = String(body.slug ?? "");
  // The row's box: two may share a slug (INV-2756).
  const asked = typeof body.boxId === "string" && body.boxId !== "" ? body.boxId : undefined;
  const choices = (await scheduler.status()).filter(row =>
    (row.kind === "schedule" || row.kind === "once") && row.slug === slug && (asked === undefined || (row.boxId ?? home) === asked));
  if (choices.length > 1) return { status: 400, body: apiError("routine-ambiguous", { slug }) };
  const entry = choices[0], box = asked ?? entry?.boxId ?? home;
  if (!access.mayReadBox(box)) return { status: 403, body: apiError("box-not-yours") };
  if (!entry) {
    const unread = registry.boxById(box) === undefined ? [] : host.skillsFor(box).current().unread ?? [];
    return unread.some(row => row.slug === slug || row.slug === undefined)
      ? { status: 409, body: apiError("routine-unreadable", { slug }) } : { status: 403, body: apiError("box-not-yours") };
  }
  const runner = scheduler.runnerDecision({ slug, runAs: entry.agent, boxId: entry.boxId }).agent; // the agent that owns it, whose box decides (INV-2094)
  if (runner && !access.mayReadAgent(runLookup(registry).agentOf(runner)?.id ?? runner)) return { status: 403, body: apiError("box-not-yours") };
  const result = await scheduler.runNow(slug, box);
  return result.ok ? { status: 200, body: { ok: true } } : { status: 400, body: { error: result.reason } };
}

export async function schedulePage(host: Orchestrator, access: Access, admin: boolean) {
  const { registry, scheduler } = host, home = registry.box.id;
  const rows = scheduleRows(await scheduler.status({ includeListeners: true }), host.routineResults.list(), { ...access, home }, scheduler.reportHistory());
  const mapping = admin ? loadConfig().routineModels : undefined;
  const choices = new Map<string, ReturnType<typeof chatModels>>();
  const schedules = rows.map(row => {
    const parsed = row.schedule && parseSchedule(row.schedule);
    return parsed && "schedule" in parsed ? { ...row, onceAt: parsed.schedule.at, describedZh: describeSchedule(parsed.schedule, "zh") } : row;
  }).map(row => {
    if (!admin || !row.runnerId || !access.canDrive(row.runnerId)) return row;
    const agent = registry.tryGet(row.runnerId);
    if (!agent) return row;
    if (!choices.has(agent.id)) choices.set(agent.id, chatModels(effectiveProviderFor(agent.profile, host.provider)));
    const key = bindingKey(routineKeyIn(row.slug, row.boxId, home), agent.id);
    return { ...row, selectedModel: mapping?.[key] ?? "" };
  });
  return {
    schedules, unread: unreadRoutines(host, access), modelChoices: Object.fromEntries(choices),
    boxes: registry.listBoxes().filter(box => access.mayReadBox(box.id)).map(box => ({ id: box.id, name: box.name })),
    defaultBox: home,
    routineTargets: registry.list().filter(agent => {
      const box = registry.boxOf(agent.id);
      return !!host.boxClientById(box.id) && access.mayReadAgent(agent.id) && access.canDrive(agent.id)
        && scheduler.runnerForNew(box.id, agent.id).agent === agent.id;
    }).map(agent => ({ id: agent.id, name: agent.profile.name, boxId: registry.boxOf(agent.id).id })),
    runnerAgents: registry.list().filter(agent => access.mayReadAgent(agent.id) &&
      scheduler.runnerForNew(registry.defaultBox().id, agent.id).agent !== undefined).map(agent => agent.profile.name),
  };
}

export async function setRoutineModel(host: Orchestrator, access: Access, body: Record<string, unknown>, record: WriteAdminAct) {
  const { registry, scheduler } = host, home = registry.box.id;
  const rows = await scheduler.status({ includeListeners: true });
  const row = rows.find(r => r.slug === body.slug && (r.boxId ?? home) === body.boxId && r.runnerId === body.runnerId);
  if (!row?.runnerId || !access.mayReadBox(row.boxId ?? home) || !access.mayReadAgent(row.runnerId) || !access.canDrive(row.runnerId)) {
    return { status: 404, body: apiError("routine-unknown", { slug: String(body.slug) }) };
  }
  const model = body.model, agent = registry.get(row.runnerId);
  if (typeof model !== "string" || (model && !chatModels(effectiveProviderFor(agent.profile, host.provider)).some(r => r.id === model))) {
    return { status: 409, body: apiError("model-choice-gone") };
  }
  const key = bindingKey(routineKeyIn(row.slug, row.boxId, home), agent.id);
  const routineModels = { ...loadConfig().routineModels };
  const refused = unrecorded(record, { act: "model.routine", box: row.boxId ?? home, subject: key, before: routineModels[key] ?? "", after: model });
  if (refused) return refused;
  if (model) routineModels[key] = model; else delete routineModels[key];
  saveConfig({ routineModels });
  return { status: 200, body: { ok: true } };
}

/** Admin role is checked at the door. Recheck the selected resident in this request's scope. */
export function setDefaultRunner({ registry }: Pick<Orchestrator, "registry">, access: Access, body: Record<string, unknown>, record: WriteAdminAct) {
  const { boxId, agentId } = body;
  const agent = typeof agentId === "string" ? registry.tryGet(agentId) : undefined;
  if (!agent || agent.profile.hidden || typeof boxId !== "string" || !registry.boxById(boxId) ||
      (agent.profile.boxId ?? registry.box.id) !== boxId || !access.mayReadBox(boxId) || !access.mayReadAgent(agent.id) || !access.canDrive(agent.id))
    return { status: 403, body: apiError("box-not-yours") };
  const path = routineDefaultPath(registry.root, boxId);
  let before: string;
  try { before = readBinding(path, boxId)?.agent ?? "unbound"; } catch { before = "unreadable"; }
  const event = { act: "routine.default", box: boxId, agentId: agent.id, requestId: randomUUID(), before, after: agent.id };
  const refused = unrecorded(record, { ...event, phase: "requested" });
  if (refused) return refused;
  publishBinding(path, { box: boxId, agent: agent.id, name: agent.profile.name, source: "admin", at: new Date().toISOString() }, true);
  const failed = unrecorded(record, { ...event, phase: "completed" });
  return failed ? { status: failed.status, body: { error: "Runner saved, completion audit unavailable", saved: true } } : { status: 200, body: { ok: true, agentId, boxId } };
}

/**
 * Sets which agent a routine runs as (INV-3421). For a person who directs the agent they name, and the agent it runs as now when
 * somebody set one: taking a routine from an agent is a decision about that agent too. `agentId` empty leaves it to the default agent.
 */
export async function setRoutineRunner(host: Orchestrator, access: Access, body: Record<string, unknown>, signedIn: string | undefined) {
  const person = signedIn ?? host.people.operator;
  const { registry, scheduler } = host, home = registry.box.id, { slug, boxId, agentId } = body;
  const row = (await scheduler.status({ includeListeners: true })).find(r => r.slug === slug && (r.boxId ?? home) === boxId);
  if (!row || typeof boxId !== "string" || typeof slug !== "string" || !access.mayReadBox(boxId)) return { status: 404, body: apiError("routine-unknown", { slug: String(slug) }) };
  const records = host.runners().runnersIn(boxId), record = records.get(boxId, slug), current = record?.runner;
  const agent = typeof agentId === "string" && agentId !== "" ? registry.tryGet(agentId) : undefined;
  if (agentId !== undefined && agentId !== "" && (!agent || agent.profile.hidden || registry.boxOf(agent.id).id !== boxId)) return { status: 403, body: apiError("box-not-yours") };
  const drives = (id: string) => access.mayReadAgent(id) && access.canDrive(id);
  if ((agent && !drives(agent.id)) || (current !== undefined && registry.has(current) && !drives(current)) || (!agent && record === undefined)) return { status: 403, body: apiError("box-not-yours") };
  records.set(boxId, slug, agent?.id, { kind: "person", id: person }, "assigned");
  return { status: 200, body: { ok: true, slug, boxId, agentId: agent?.id ?? null } };
}

/** A routine made on the page runs as the agent it was made for, from then on: the person who made it said so (INV-3421). */
export function routineMadeBy(host: Orchestrator, boxId: string, slug: string, runner: string, signedIn: string | undefined): void {
  host.scheduler.created(slug, boxId); // a new routine, in its box (INV-2689, INV-2784)
  host.runners().runnersIn(boxId).set(boxId, slug, runner, { kind: "person", id: signedIn ?? host.people.operator }, "page");
}

type Setting = {
  admin: boolean;
  set(host: Orchestrator, access: Access, body: Record<string, unknown>, record: WriteAdminAct, signedIn: string | undefined): Promise<{ status: number; body: unknown }>;
};

/**
 * The routes that set something on a routine, and who may ask: the model and the sandbox's default runner are an Admin's;
 * who one routine runs as is for anybody signed in, checked against the agents they direct.
 */
export function scheduleSetting(route: string): Setting | undefined {
  if (route === "POST /api/schedules/editor") return { admin: false, set: routineEditor };
  if (route === "POST /api/schedules/model") return { admin: true, set: async (host, access, body, record) => setRoutineModel(host, access, body, record) };
  if (route === "POST /api/schedules/default-runner") return { admin: true, set: async (host, access, body, record) => setDefaultRunner(host, access, body, record) };
  if (route === "POST /api/schedules/runner") return { admin: false, set: async (host, access, body, _record, signedIn) => setRoutineRunner(host, access, body, signedIn) };
  return undefined;
}
