/**
 * `GET /api/health-report` (docs/136): the health page's one read. It gathers the facts from the records that hold them
 * and adds them up for this reader (host/health-report.ts). It writes nothing. The caller has checked the role.
 */

import { join } from "node:path";
import { agentboxHome } from "../config.ts";
import { runFacts, turnFacts, waitFacts } from "../host/health-records.ts";
import { healthReport, type HealthNames, type HealthSelection } from "../host/health-report.ts";
import type { Orchestrator } from "../host/orchestrator.ts";
import { turnLedgerPath } from "../host/resume.ts";
import { scheduleLogPath } from "../host/schedule.ts";
import { KNOWN_TOOL_NAMES } from "../host/skills.ts";
import { readsAll, type Reach, type Reader } from "./reach.ts";
import { selectionOf, usageWorld } from "./usage-report-route.ts";

const DAY = 86_400_000;
/** As far back as the page asks. A longer read would hold up the host for one page. */
const FURTHEST = 92 * DAY;

export function healthSelectionOf(params: URLSearchParams, now = Date.now()): HealthSelection {
  const { from, to, timeZone, filters } = selectionOf(params), agent = filters.agent?.[0];
  return { from: Math.min(now, Math.max(from ?? now - 7 * DAY, now - FURTHEST)), ...(to !== undefined ? { to } : {}), timeZone, ...(agent !== undefined ? { agent } : {}) };
}

type Host = Pick<Orchestrator, "usage" | "turns"> & Parameters<typeof usageWorld>[0];

export async function healthReportFor(url: URL, host: Host, who: Reader | undefined, reach: Pick<Reach, "agent" | "task">): Promise<unknown> {
  const selection = healthSelectionOf(url.searchParams), { from } = selection, home = agentboxHome(), world = await usageWorld(host, who, reach);
  const names: HealthNames = { all: readsAll(who), mayRead: world.mayRead, ownTool: name => KNOWN_TOOL_NAMES.has(name), routineName: routine => world.workName({ routine }) };
  const turns = turnFacts(turnLedgerPath(), from, host.turns?.boot);
  const waits = waitFacts({ policy: join(home, "policy.jsonl"), questions: join(home, "questions.jsonl"), secrets: join(home, "secret-requests.jsonl"), desktops: join(home, "handovers.jsonl") }, from);
  const runs = runFacts(scheduleLogPath(), from, routine => host.scheduler.keyOf(routine), key => host.scheduler.inFlight(key));
  // The page is about the host's own turns: what an engine's model did through the relay is on the same record and not in these figures.
  const { cut, damaged, ...all } = host.usage.calls.sums(), own = (one: { engine?: string }) => one.engine === undefined;
  const calls = all.calls.filter(own), tools = all.tools.filter(own), first = calls.reduce((least, one) => (one.at < least ? one.at : least), "~");
  return {
    ...healthReport({ turns: turns.facts, waits: waits.facts, runs: runs.facts, calls, tools }, selection, names), timeZone: selection.timeZone,
    /** Where the record of model and tool calls starts, whether older ones are gone for good, and whether a line of any record could not be read. */
    record: { ...(calls.length > 0 ? { callsFrom: Date.parse(first) } : {}), cut, damaged: damaged || turns.damaged || waits.damaged || runs.damaged },
  };
}
