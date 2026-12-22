/**
 * The event ledger from the page, and the ledgers `/api/v1` reads (INV-2695, INV-2712, INV-2711).
 *
 * `GET /api/event-ledger` is the System page's Events view: the intake's ledger through `eventsFor` (host/event-ledger.ts), the
 * one reading `agentbox events` and `GET /api/v1/event-ledger` make too, filtered to the agents the caller may read and with
 * held values scrubbed from the words. `ledgerAccess` hands `/api/v1` the same ledger and the scheduler whose runs the page's
 * `GET /api/schedules/runs` reads.
 */

import type { EventIntake } from "../host/event-intake.ts";
import { eventsFor } from "../host/event-ledger.ts";
import type { ExceptionLedger } from "../host/exceptions.ts";
import { outboundRedactor } from "../host/redact-outbound.ts";
import type { Scheduler } from "../host/schedule.ts";
import type { LedgerAccess } from "./client-api/ledgers.ts";

type Held = { heldValues(): Parameters<typeof outboundRedactor>[0] };
const SOURCES = new Set(["channel", "webhook", "listener", "routine"]);

export function eventLedgerRoute(route: string, url: URL, intake: Pick<EventIntake, "list"> | undefined, sees: (agentId: string) => boolean, vault: Held): { status: number; body: unknown } | undefined {
  if (route !== "GET /api/event-ledger") return undefined;
  const query = url.searchParams, source = query.get("source") ?? undefined, open = query.get("open");
  const limit = Math.max(1, Math.min(200, Number(query.get("limit") ?? 50) || 50));
  const filter = {
    ...(query.get("agent") !== null ? { agentId: query.get("agent")! } : {}), ...(source !== undefined && SOURCES.has(source) ? { source: source as "channel" } : {}),
    ...(open === "true" || open === "false" ? { open: open === "true" } : {}), ...(query.get("after") !== null ? { after: query.get("after")! } : {}), limit,
  };
  const page = eventsFor(intake?.list() ?? [], { sees, redact: outboundRedactor(vault.heldValues()) }, filter);
  return { status: 200, body: { events: page.items, more: page.more } };
}

/** What `/api/v1` reads the ledgers through (client-api/ledgers.ts). */
export function ledgerAccess(
  orchestrator: { eventIntake?: Pick<EventIntake, "list">; scheduler: Scheduler; exceptions: Pick<ExceptionLedger, "list"> },
  registry: LedgerAccess["registry"],
  vault: Held,
): { ledgers: LedgerAccess } {
  return {
    ledgers: {
      events: () => orchestrator.eventIntake?.list() ?? [],
      redact: text => outboundRedactor(vault.heldValues())(text),
      scheduler: orchestrator.scheduler,
      registry,
      entry: id => orchestrator.exceptions.list().find(entry => entry.id === id),
    },
  };
}
