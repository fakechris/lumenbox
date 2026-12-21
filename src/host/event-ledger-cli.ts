import { agentTargetByName } from "../identity-target.ts";
/**
 * `agentbox events` (INV-2695): the event ledger as the System page's Events view lists it — each event's source, words,
 * urgency, where an answer goes and every step of how it was handled — read by the same function (`eventsFor`,
 * event-ledger.ts) from the file the intake writes. Read straight from the file, like `agentbox routines runs`, so it
 * answers while the host is down, which is when somebody asks what became of last night's alert. The operator's own
 * command: it reads every agent's events, as the page does for the installation's own credential, with held values scrubbed.
 */

import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import { agentboxHome } from "../config.ts";
import { heldValues } from "./audit-export.ts";
import type { EventSource } from "./event-intake.ts";
import { readEventLedger } from "./event-intake.ts";
import { eventsFor, formatEvents } from "./event-ledger.ts";
import { outboundRedactor } from "./redact-outbound.ts";

const SOURCES: readonly string[] = ["channel", "webhook", "listener", "routine"] satisfies readonly EventSource[];
const USAGE = "Usage: agentbox events [--agent <name or id>] [--source channel|webhook|listener|routine] [--open | --closed] [--limit N]";

export function cmdEvents(args: readonly string[], out: (line: string) => void, err: (line: string) => void, home = agentboxHome()): number {
  const given: Record<string, string> = {}, said = new Set<string>();
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!, next = args[at + 1];
    if ((arg === "--agent" || arg === "--source" || arg === "--limit") && next !== undefined) { given[arg] = next; at += 1; }
    else if (arg === "--open" || arg === "--closed") said.add(arg);
    else { err(USAGE); return 1; }
  }
  const source = given["--source"];
  if ((source !== undefined && !SOURCES.includes(source)) || said.size > 1) {
    err(USAGE);
    return 1;
  }
  const registry = new AgentRegistry(join(home, "agents"));
  const named = given["--agent"], agent = named === undefined ? undefined : agentTargetByName(registry.list(), named);
  if (named !== undefined && agent === undefined) {
    err(`No agent "${named}".`);
    return 1;
  }
  const limit = Math.max(1, Number(given["--limit"]) || 20);
  const open = said.has("--open") ? { open: true } : said.has("--closed") ? { open: false } : {};
  const page = eventsFor(readEventLedger(join(home, "events.jsonl")), { sees: () => true, redact: outboundRedactor(heldValues(home)) }, {
    ...(agent !== undefined ? { agentId: agent.id } : {}), ...(source !== undefined ? { source: source as EventSource } : {}), ...open, limit,
  });
  for (const line of formatEvents(page.items, id => registry.tryGet(id)?.profile.name ?? id)) out(line);
  if (page.more) out(`(older events: --limit ${limit * 2})`);
  return 0;
}
