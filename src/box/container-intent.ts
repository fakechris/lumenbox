/**
 * One actor changes a container at a time, and everybody else can read who and what (INV-2852).
 *
 * A container is started, re-created, updated and stopped by several hands: the server's keeper,
 * which starts a box it finds stopped; the Settings page; and `agentbox box up`, `rebuild` and
 * `update` in a terminal, each its own process. Nothing told one about another. A re-create stops
 * the old container before it runs the new one, and may pull an image for minutes first; a keeper
 * that looked in between saw a stopped box and started it, or ran its own — removing the container
 * the other had just created, since a run begins by clearing the name.
 *
 * So whoever is about to change a container writes down what it intends, in a file named for the
 * container, before the first step — the image pull included — and removes it after the last. The
 * file names its holder the way the home's lock does (home-lock.ts): by pid and by when that
 * process started, so a holder that died is not obeyed. A second actor that finds a live holder
 * does not act: it is told who holds the container and for what. The keeper reads the same file
 * and leaves a container alone while anyone holds it.
 *
 * One lock and one record per container, as each personal box has (host/personal-boxes.ts). What
 * the holder does inside is its own business: a re-create stops and starts under one intent.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { reserveWriter } from "../process-lock.ts";
import { join } from "node:path";
import { processStart } from "../host/home-lock.ts";

export type ContainerAction = "start" | "re-create" | "stop";

export interface ContainerIntent {
  reserved?: true;
  action: ContainerAction;
  pid: number;
  /** When the holder's process started, where the system can say. */
  started?: string;
  at: string;
}

/** Somebody else is changing this container now. */
export class ContainerBusyError extends Error {
  constructor(readonly containerName: string, readonly holder: ContainerIntent) {
    super(`Container ${containerName} is being changed by another LumenBox process (pid ${holder.pid}: ${holder.action}, since ${holder.at}). Wait for it to finish, then try again; nothing was changed by this one.`);
    this.name = "ContainerBusyError";
  }
}

export interface IntentOptions {
  /** The directory the records are kept in: the installation's home. */
  dir: string;
  pid?: number;
  alive?: (pid: number) => boolean;
  startOf?: (pid: number) => string | undefined;
  now?: () => Date;
}

const fileFor = (dir: string, containerName: string) => join(dir, `container-intent-${containerName.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);

function there(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function read(path: string): ContainerIntent | undefined {
  try {
    const row = JSON.parse(readFileSync(path, "utf8")) as ContainerIntent;
    return typeof row?.pid === "number" ? row : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the process a record names is still the one that wrote it. */
function holds(intent: ContainerIntent, options: IntentOptions): boolean {
  if (!(options.alive ?? there)(intent.pid)) return false;
  if (intent.started === undefined) return true;
  const seen = (options.startOf ?? processStart)(intent.pid);
  return seen === undefined || seen === intent.started;
}

/** What is being done to this container right now, and by whom; undefined when nobody holds it. A record whose holder died says nothing. */
export function containerIntent(containerName: string, options: IntentOptions): ContainerIntent | undefined {
  const intent = read(fileFor(options.dir, containerName));
  return intent !== undefined && holds(intent, options) ? intent : undefined;
}

/** The containers this call chain already holds: a step inside a held intent (a re-create's own stop) is part of it. */
const inside = new AsyncLocalStorage<ReadonlySet<string>>();

/**
 * Runs `run` as the one actor on this container, or throws `ContainerBusyError` naming the actor that is.
 * The record is there before `run` starts and gone when it ends, however it ends.
 */
export async function withContainerIntent<T>(containerName: string, action: ContainerAction, options: IntentOptions, run: () => Promise<T>): Promise<T> {
  const path = fileFor(options.dir, containerName);
  if (inside.getStore()?.has(path)) return run();
  const pid = options.pid ?? process.pid, started = (options.startOf ?? processStart)(pid);
  const mine: ContainerIntent = { reserved: true, action, pid, ...(started !== undefined ? { started } : {}), at: (options.now?.() ?? new Date()).toISOString() };
  const release = reserveWriter(path, () => {
    const held = read(path);
    return held ? new ContainerBusyError(containerName, held) : new Error(`Container ${containerName} is busy. Try again shortly.`);
  });
  try {
    const held = read(path);
    if (held && !held.reserved && holds(held, options)) throw new ContainerBusyError(containerName, held);
    writeFileSync(path, JSON.stringify(mine) + "\n", { mode: 0o600 });
    const active = new Set([...(inside.getStore() ?? []), path]);
    try { return await inside.run(active, run); }
    finally {
      active.delete(path);
      rmSync(path, { force: true });
    }
  } finally { release(); }
}
