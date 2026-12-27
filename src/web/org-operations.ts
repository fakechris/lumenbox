import { join } from "node:path";
import { ADMINISTRATION_LEDGER, type AdminAct } from "../host/admin-ledger.ts";
import { ledgerSources, streamLines } from "../host/audit-package.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import type { PersonalBoxes } from "../host/personal-boxes.ts";
import type { Principals } from "../host/principals.ts";

type Inventory = ReturnType<PersonalBoxes["inventory"]>;
type Entry = AdminAct & { at: string };

export function handovers(entries: Entry[], boxes: Inventory, active: (id: string) => boolean) {
  const finished = new Set(entries.filter(e => e.act === "handover.revoked").map(e => e.requestId));
  const byId = new Map(boxes.map(b => [b.id,b]));
  return entries.filter(e => e.act === "handover.open" && e.person && e.requestId).reverse().map(e => {
    const revoked = finished.has(e.requestId) && !active(e.person!);
    const assets = (e.items ?? []).map(({ title }) => {
      const b = byId.get(title);
      const state = !b ? "missing" : b.pendingRemoval ? "review" : b.owner === e.person ? b.retained ? "retained" : "review"
        : b.handedFrom?.owner !== e.person || (e.to && e.to !== b.owner) ? "review"
        : Array.isArray(b.handedFrom?.clear) ? "cleared" : "pending";
      return { id:title, owner:b?.owner, state };
    });
    return { id:e.requestId, person:e.person, by:e.by, at:e.at, to:e.to, revoked, assets,
      complete: revoked && assets.every(a => a.state === "cleared") };
  });
}

export async function readHandovers(home: string, boxes: PersonalBoxes, people: Principals) {
  const entries: Entry[] = [];
  for await (const line of streamLines(ledgerSources(join(home, ADMINISTRATION_LEDGER)))) {
    const event = JSON.parse(line) as Entry;
    if (event.act === "handover.open" || event.act === "handover.revoked") entries.push(event);
  }
  people.reload();
  return handovers(entries, boxes.inventory(), id => !!people.byId(id));
}

export async function operations(host: Orchestrator, readable: (box: string) => boolean, drive: (agent: string) => boolean) {
  const { registry, scheduler, bus } = host;
  const rows = await scheduler.status({ includeListeners:true });
  const results = host.routineResults.list();
  const live = bus.flight.all();
  const tokens = new Map<string,number>();
  if (live.length) {
    const ids = new Set(live.map(turn => turn.turnId));
    for (const row of host.usage.since(0,Number.MAX_SAFE_INTEGER)) {
      if (!row.turnId || !ids.has(row.turnId) || row.rejection) continue;
      tokens.set(row.turnId,(tokens.get(row.turnId) ?? 0) + row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens);
    }
  }
  const agents = registry.list().map(({ id }) => {
    const box = registry.boxOf(id).id;
    const turns = live.filter(t => t.agentId === id).map(t => ({
      at:t.startedAt, tokens:tokens.get(t.turnId) ?? 0, overlap:!!t.workId && live.some(o => o !== t && o.workId === t.workId && o.agentId === id),
      kind:t.routineRunId ? "routine" : t.userDriven ? "user" : "background",
      ...(readable(box) && drive(id) ? { stop:{ agent:id, turnId:t.turnId, executionId:t.executionId } } : {}),
    }));
    const profile = readable(box) ? registry.get(id).profile : undefined;
    const visible = profile && !profile.hidden;
    return { id, box, turns, ...(visible ? { name: profile.name } : {}), assignable:!!visible && drive(id) };
  });
  const routines = rows.map(r => {
    const box = r.boxId ?? registry.box.id;
    const last = r.runnerId && registry.tryGet(r.runnerId) && registry.boxOf(r.runnerId).id === box
      ? results.find(x => x.slug === r.slug && x.agentId === r.runnerId) : undefined;
    return { box, kind:r.kind, runner:r.runnerId, running:r.running, paused:r.paused, failures:r.failures,
      next:r.nextRun, last:r.lastRun, pending:r.pendingPushes, unavailable:r.historyUnavailable,
      ...(readable(box) ? { slug:r.slug, verdict:last?.verdict, delivered:last?.delivered } : {}) };
  });
  return { agents, routines };
}
