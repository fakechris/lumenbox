/**
 * Why the calls of a batch that have not run are not going to (INV-2850). A person's Send now leaves the turn
 * running; a stop ends it — a person's Stop, an interruption, or the work the turn was for being cancelled.
 */
export type BatchCut = "send_now" | "stopped";

/** What a call that was not run is told, the same words for every call a cut reaches. */
export function notRun(why: BatchCut): string {
  return why === "send_now" ? "Not run: a person chose Send now." : "Not run: the turn was stopped before this call started. Nothing it would have done has happened.";
}

/**
 * Runs a batch of tool calls, and returns exactly one result for each, whatever cuts it short. Before every
 * sequential call and every parallel group `cut` is asked: once it answers, every call not yet started gets
 * the `skipped` result and nothing more is started, so the results of the calls that did run are kept and a
 * call after the cut costs nothing. A group already running is waited for: its calls end before the batch does.
 */
export async function runToolBatch<T extends { name: string }, R>(
  tools: readonly T[], parallel: ReadonlySet<string>, limit: number,
  run: (tool: T) => Promise<R>, skipped: (tool: T, why: BatchCut) => NoInfer<R>, cut: () => BatchCut | undefined,
): Promise<R[]> {
  const done: R[] = [];
  for (let at = 0; at < tools.length;) {
    const first = tools[at]!;
    const why = cut();
    if (why !== undefined) {
      done.push(...tools.slice(at).map(tool => skipped(tool, why)));
      break;
    }
    if (!parallel.has(first.name)) {
      done.push(await run(first));
      at += 1;
      continue;
    }
    let until = at + 1;
    while (until < tools.length && until - at < limit && parallel.has(tools[until]!.name)) until += 1;
    done.push(...await Promise.all(tools.slice(at, until).map(run)));
    at = until;
  }
  return done;
}
