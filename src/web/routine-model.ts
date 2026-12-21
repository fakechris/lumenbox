import { randomUUID } from "node:crypto";
import { publishBinding, readBinding, routineDefaultPath } from "../host/routine-default.ts";
import { loadConfig, saveConfig } from "../config.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import { bindingKey } from "../host/routine-model.ts";
import { routineKeyIn } from "../host/routine-ledger.ts";
import { chatModels } from "../host/chat-model.ts";
import { effectiveProviderFor } from "../host/provider.ts";
import { scheduleRows } from "./process-view.ts";
import { apiError } from "./api-error.ts";
import { unrecorded } from "./admin-act.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";

type Access = { mayReadBox(id: string): boolean; mayReadAgent(id: string): boolean; canDrive(id: string): boolean };
export async function schedulePage(host: Orchestrator, access: Access, admin: boolean) {
  const { registry, scheduler } = host, home = registry.box.id;
  const rows = scheduleRows(await scheduler.status({ includeListeners: true }), host.routineResults.list(), { ...access, home }, scheduler.reportHistory());
  const mapping = admin ? loadConfig().routineModels : undefined;
  const choices = new Map<string, ReturnType<typeof chatModels>>();
  const schedules = rows.map(row => {
    if (!admin || !row.runnerId || !access.canDrive(row.runnerId)) return row;
    const agent = registry.tryGet(row.runnerId);
    if (!agent) return row;
    if (!choices.has(agent.id)) choices.set(agent.id, chatModels(effectiveProviderFor(agent.profile, host.provider)));
    const key = bindingKey(routineKeyIn(row.slug, row.boxId, home), agent.id);
    return { ...row, selectedModel: mapping?.[key] ?? "" };
  });
  return {
    schedules, modelChoices: Object.fromEntries(choices),
    boxes: registry.listBoxes().filter(box => access.mayReadBox(box.id)).map(box => ({ id: box.id, name: box.name })),
    defaultBox: home,
    routineTargets: registry.list().filter(agent => {
      const box = registry.boxOf(agent.id);
      return !!host.boxClientById(box.id) && access.mayReadAgent(agent.id) && access.canDrive(agent.id)
        && scheduler.runnerDecision({ slug: "", boxId: box.id, runAs: agent.id }).agent === agent.id;
    }).map(agent => ({ id: agent.id, name: agent.profile.name, boxId: registry.boxOf(agent.id).id })),
    runnerAgents: registry.list().filter(agent => access.mayReadAgent(agent.id) &&
      scheduler.runnerDecision({ slug: "", boxId: registry.defaultBox().id, runAs: agent.id }).agent !== undefined).map(agent => agent.profile.name),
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
