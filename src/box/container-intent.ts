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
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { processStart } from "../host/home-lock.ts";

export type ContainerAction = "start" | "re-create" | "stop";

export interface ContainerIntent {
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
  const mine: ContainerIntent = { action, pid, ...(started !== undefined ? { started } : {}), at: (options.now?.() ?? new Date()).toISOString() };
  mkdirSync(dirname(path), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      // Exclusive create: of two actors arriving together, one gets the file and the other reads it.
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, `${JSON.stringify(mine)}\n`);
      closeSync(fd);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const held = read(path);
      if (held !== undefined && holds(held, options)) throw new ContainerBusyError(containerName, held);
      if (attempt >= 2) throw new Error(`${path} could not be taken. Remove it if no LumenBox process is changing the box, then try again.`);
      rmSync(path, { force: true }); // its holder died half way: the container is whatever it left, which the caller reads next
    }
  }
  try {
    return await inside.run(new Set([...(inside.getStore() ?? []), path]), run);
  } finally {
    if (read(path)?.pid === pid) rmSync(path, { force: true });
  }
}
