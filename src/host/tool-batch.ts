export async function runToolBatch<T extends { name: string }, R>(
  tools: readonly T[], parallel: ReadonlySet<string>, limit: number,
  run: (tool: T) => Promise<R>, skipped: (tool: T) => R, interrupted: () => boolean,
): Promise<R[]> {
  const done: R[] = [];
  for (let at = 0; at < tools.length;) {
    const first = tools[at]!;
    if (interrupted()) {
      done.push(...tools.slice(at).map(skipped));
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
