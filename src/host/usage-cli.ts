/**
 * `agentbox usage`: what the model cost, from the records; and `agentbox usage export <work>` (INV-3593), one piece of work
 * as an ATIF 2.0 trajectories file. The export is asked of the running server, so that who may read the work is decided
 * where every other reading of it is. It writes structure, times and counts, no text; then says what the file could not say.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describeSpend, summariseSpend } from "./spend.ts";
import { TaskStore } from "./tasks.ts";
import { UsageLog } from "./usage.ts";
import { describeLeft, type ExportLeft } from "./work-export.ts";

interface Deps { home: string; base: string; token: () => string; out: (line: string) => void; err: (line: string) => void }

export async function cmdUsage(rest: string[], deps: Deps): Promise<number> {
  const { out } = deps, [sub] = rest;
  if (sub === "export") return cmdUsageExport(rest.slice(1), deps);
  const flag = (name: string): string | undefined => {
    const at = rest.indexOf(name);
    return at === -1 ? undefined : rest[at + 1];
  };

  const log = new UsageLog();
  const records = log.since(0, Number.MAX_SAFE_INTEGER);

  // A task is costed through the turns its own history records, which is the join the
  // board was already writing down and nothing could use.
  let turnIds: string[] | undefined;
  const taskId = flag("--task");
  if (taskId !== undefined) {
    const task = new TaskStore().get(taskId);
    if (task === undefined) {
      out(`no task ${taskId}`);
      return 1;
    }
    turnIds = [...new Set(task.history.map(change => change.run).filter(run => run !== undefined))];
    if (turnIds.length === 0) {
      out(`${taskId} has no agent runs on its history — nothing to cost`);
      return 0;
    }
  }

  // Rates are configuration, never baked in: prices change and differ per account, and a
  // table in source is a number that goes quietly wrong while still looking authoritative.
  let rates = {};
  try {
    rates = (JSON.parse(readFileSync(join(deps.home, "config.json"), "utf8")) as { rates?: object }).rates ?? {};
  } catch {
    // No config, or no rates in it. Tokens are still reported; money is withheld and said so.
  }

  const report = summariseSpend(records, {
    ...(flag("--day") !== undefined ? { day: flag("--day")! } : {}),
    ...(flag("--work") !== undefined ? { workId: flag("--work")! } : {}),
    ...(turnIds !== undefined ? { turnIds } : {}),
    rates,
    compacted: log.compacted(),
  });
  for (const line of describeSpend(report)) out(line);
  return 0;
}

export async function cmdUsageExport(argv: string[], deps: Omit<Deps, "home">): Promise<number> {
  const at = argv.indexOf("--out"), named = at === -1 ? undefined : argv[at + 1], work = argv.find((one, i) => !one.startsWith("--") && (at === -1 || i !== at + 1));
  if (!work || (at !== -1 && !named)) { deps.err("Usage: agentbox usage export <work> [--out <file>]"); return 1; }
  let reply: Response;
  try {
    reply = await fetch(`${deps.base}/api/usage-report?${new URLSearchParams({ root: work, export: "atif" })}`, { headers: { authorization: `Bearer ${deps.token()}` }, signal: AbortSignal.timeout(60_000) });
  } catch {
    deps.err("No running LumenBox answered. Start it (`agentbox web` or the app) and try again: the running server decides who may read a piece of work.");
    return 1;
  }
  const body = (await reply.json().catch(() => ({}))) as { file?: string; left?: ExportLeft; gone?: boolean; error?: string };
  if (!reply.ok) { deps.err(String(body.error ?? `The server answered ${reply.status}.`)); return 1; }
  if (body.gone || typeof body.file !== "string" || !body.left) { deps.err(`No piece of work ${work} that is yours to read. Nothing was written.`); return 1; }
  const path = resolve(named ?? `${work.replace(/[^A-Za-z0-9._-]+/g, "_")}.atif.jsonl`);
  // Only its writer reads it by default, and a file already there is somebody's: it is never written over.
  try { writeFileSync(path, body.file, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    deps.err(`${path} is already there. Nothing was written. Name another file with --out, or move that one away first.`);
    return 1;
  }
  out(deps, `Wrote ${path}`);
  for (const line of describeLeft(body.left)) out(deps, line);
  return 0;
}
const out = (deps: Pick<Deps, "out">, line: string) => deps.out(line);
