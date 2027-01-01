/**
 * Shell execution inside the box.
 *
 * This deliberately runs the command through a shell: it is the agent's bash tool,
 * and pipes, redirection, and globbing are the point. The security boundary is the
 * container, not argument quoting — which is why the daemon requires a token and
 * why the box should never be given credentials you would not hand to the model.
 */

import { StringDecoder } from "node:string_decoder";
import { envNumber } from "./desktop-resources.ts";
import type { ChildProcess } from "node:child_process";
import { scopedSpawn, stopSupervisor } from "./scope-supervisor.ts";
import { createHash } from "node:crypto";
import fs, { mkdirSync, openSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { JobLimitError } from "./job-limits.ts";
import { killTree } from "./process-tree.ts";
import type { Confine } from "./confinement.ts";
import type { WrappedCommand } from "../host/host-sandbox.ts";
import { minimalEnv } from "../host/minimal-env.ts";
import { agentShell } from "../host/agent-shell.ts";
import { DURABLE_RESULT_CHARS, type ExecRequest, type ExecResult, type JobStartedResult } from "../protocol/index.ts";

const DEFAULT_TIMEOUT_MS = 120_000;
/**
 * The longest any one command may run.
 *
 * There is a ceiling because an exec holds an HTTP request and a turn open for its whole duration,
 * so an unbounded one is a wedged turn nobody can see into. Ten minutes is not the limit of what
 * the box can do — a longer job is started detached and polled — it is the limit of what can
 * usefully be done while something waits for the answer.
 *
 * The effective value comes back on the result. It used to be clamped silently, so a caller asking
 * for an hour was killed at ten minutes with nothing saying why, and would reasonably conclude the
 * command itself had failed.
 */
export const MAX_TIMEOUT_MS = 600_000;
/** Per-stream cap. Tool results this large are already useless to the model. */
export const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

/**
 * Where output too large for a tool result is kept, and the words that announce it.
 *
 * The marker is a contract between two sides that never call each other: the daemon
 * writes it into the truncation notice, and the host recognises it when trimming that
 * notice down for the transcript — because a pointer that survives one truncation and
 * not the next points at nothing. Grep for the marker to find both halves.
 */
/**
 * The spool's fixed home.
 *
 * It used to honour `BOXD_SPOOL_DIR`, and that made the backup exclusion a lie: the host
 * excludes the literal `./.spool` from a volume archive, so pointing the daemon at
 * `/home/box/work/full-output` put every command's untruncated output back into every
 * upgrade backup. Two ways to fix it — teach the host the box's environment, or stop the
 * box having one — and this is the cheaper and the sounder, because the exclusion cannot
 * drift from a constant it shares.
 *
 * The tests that need a different directory pass one to `BoundedOutput` directly, which
 * is where the parameter always was.
 */
export const SPOOL_DIR = "/home/box/work/.spool";

/**
 * Where this daemon spools: the fixed path in the container, and `<work>/.spool` on a
 * host box (INV-438), whose work directory is wherever the person put it. The property
 * the exclusion relies on holds either way — the spool is `./.spool` *of the work tree*,
 * never somewhere an archive of that tree would not see it as such.
 */
export function spoolDir(): string {
  const work = process.env.AGENTBOX_WORK_DIR;
  return work !== undefined && work !== "" ? `${work}/.spool` : SPOOL_DIR;
}
export const SPILL_MARKER = "full output kept:";

/**
 * Output past this goes to a file, whether or not the daemon itself drops any.
 *
 * Three thresholds for three different jobs, and this one was measured against the wrong
 * one. The 2 MiB cap above protects the daemon's memory and is where bytes are *lost*.
 * The host shows the model up to 20,000 characters. And the host's *transcript* keeps
 * `DURABLE_RESULT_CHARS` — two thousand. This threshold was set below the display cap, so
 * a result between 2 KB and 16 KB was shown to the model in full, stored as a 2 KB head,
 * and given no pointer: the tail was durably gone and nothing said so. The adversarial
 * review of docs/15 found it with a command producing 2,500 characters.
 *
 * So it is now pinned to the *durable* limit, which is the only one where bytes stop
 * being recoverable. Spilling starts earlier and more often than before — that is the
 * point, and the cost is small files in a directory that is reaped and is no longer
 * copied into backups.
 */
export const SPILL_AT_BYTES = envNumber("BOXD_SPILL_AT_BYTES", DURABLE_RESULT_CHARS);

/**
 * Collects a stream up to the cap and counts the rest.
 *
 * The cap used to be applied at the end, over everything the process had written: every chunk was
 * retained and then concatenated and truncated. So the advertised 2 MiB limit bounded the *result*
 * and not the memory — `yes`, a runaway logger or a verbose build could take the container's whole
 * allowance and kill the daemon before it had anything to return, which reads as the box crashing
 * rather than as a command producing too much output.
 *
 * Once full, the first third stays fixed and the rest is a circular buffer.
 * The spool takes the original bytes before the preview can overwrite them.
 */
export class BoundedOutput {
  private bytes = Buffer.alloc(0);
  private cursor = 0;
  private kept = 0;
  private dropped = 0;
  /** Everything the command wrote, including what neither the cap nor the host will show. */
  private seen = 0;
  /** Where everything went, once there was more of it than fits in a tool result. */
  private spoolPath: string | undefined;
  private spool: number | undefined;
  private spoolFailed = false;

  private append(fd: number, chunk: Buffer): void {
    for (let offset = 0; offset < chunk.length;) {
      const count = fs.writeSync(fd, chunk.subarray(offset));
      if (!count) throw Error("No progress writing command output");
      offset += count;
    }
  }

  /**
   * @param spoolDir where to keep the full output when it outgrows the cap. Absent
   * means no spilling, which is what every existing caller and test gets.
   * @param spoolName the file's name, unique per stream per command.
   */
  constructor(
    private readonly spoolDir?: string,
    private readonly spoolName?: string
  ) {}

  /**
   * Opens the spool on first overflow and back-fills what was already kept.
   *
   * Lazily, because the overwhelming majority of commands produce a line or two and
   * should not pay for a file descriptor, and eagerly-from-the-start would put every
   * `ls` on disk. The back-fill is what makes the file the *whole* output rather than
   * only the part that did not fit.
   */
  private openSpool(): void {
    if (this.spool !== undefined || this.spoolDir === undefined || this.spoolName === undefined) {
      return;
    }
    if (this.dropped) throw Error("Earlier command output was already discarded");
    mkdirSync(this.spoolDir, { recursive: true });
    const path = join(this.spoolDir, this.spoolName);
    this.spool = openSync(path, "w");
    this.spoolPath = path;
    this.append(this.spool, this.bytes.subarray(0, this.kept));
  }

  push(chunk: Buffer): void {
    this.seen += chunk.length;
    if (!this.spoolFailed && this.seen > SPILL_AT_BYTES) {
      try {
        this.openSpool();
        if (this.spool !== undefined) this.append(this.spool, chunk);
      } catch {
        // Reopening could lose the prefix. A failed copy never affects command execution.
        this.spoolFailed = true;
        this.close();
      }
    }

    if (this.seen > this.bytes.length && this.bytes.length < MAX_OUTPUT_BYTES) {
      const next = Buffer.allocUnsafe(Math.min(MAX_OUTPUT_BYTES, Math.max(this.seen, 1024, this.bytes.length * 2)));
      this.bytes.copy(next, 0, 0, this.kept);
      this.bytes = next;
    }
    let offset = 0;
    while (offset < chunk.length) {
      if (this.cursor === MAX_OUTPUT_BYTES) this.cursor = Math.floor(MAX_OUTPUT_BYTES / 3);
      const n = chunk.copy(this.bytes, this.cursor, offset);
      this.cursor += n;
      offset += n;
    }
    this.kept = Math.min(this.seen, MAX_OUTPUT_BYTES);
    this.dropped = this.seen - this.kept;
  }

  /** Closes the spool. Safe to call when there never was one. */
  close(): void {
    if (this.spool === undefined) return;
    try {
      fs.closeSync(this.spool);
    } catch {
      this.spoolFailed = true;
    }
    this.spool = undefined;
  }

  /** Bytes actually held. The claim the cap makes, and the one worth asserting on. */
  retained(): number {
    return this.kept;
  }

  /** Bytes seen and thrown away. */
  discarded(): number {
    return this.dropped;
  }

  toString(label: string): string {

    // The pointer rides whenever a file exists, not only when the daemon dropped
    // something — because the trimming that loses most output happens upstream, and a
    // result that arrives whole here can still reach the model in pieces. It goes
    // last, which is where the host's own middle-truncation keeps it.
    const where = this.spoolFailed ? `\n\n[full output unavailable: failed to save ${label}]` :
      this.spoolPath === undefined
        ? ""
        : `\n\n[${SPILL_MARKER} ${this.spoolPath} — all ${this.seen} bytes of ${label}]`;
    if (this.dropped === 0) return this.bytes.toString("utf8", 0, this.kept) + where;
    const front = Math.floor(MAX_OUTPUT_BYTES / 3);
    const tail = Buffer.concat([this.bytes.subarray(this.cursor), this.bytes.subarray(front, this.cursor)]);
    // Do not manufacture replacement characters at either side of a UTF-8 cut.
    const head = new StringDecoder("utf8").write(this.bytes.subarray(0, front));
    let start = 0;
    while (start < 3 && (tail[start]! & 0xc0) === 0x80) start++;
    const omitted = this.dropped + start + Math.max(0, front - Buffer.byteLength(head));
    return head + "\n[… middle omitted …]\n" + tail.toString("utf8", start) +
      `\n\n[${label} truncated: ${omitted} bytes omitted from middle]${where}`;
  }
}

/**
 * Deletes spool files older than a day, once, at startup.
 *
 * Kept because they are evidence for the turn that made them and dead weight after
 * it: a box that ran a hundred verbose builds should not carry every one of them
 * forever. A day is well past the life of any transcript entry that still points here.
 *
 * A day was not a ceiling: agents auditing their own history wrote 3.2 GB of spool inside one
 * (2026-11-04). Past `maxTotalBytes` the oldest go first, whatever their age, except a file
 * written in the last ten minutes — a command may still be writing it (INV-1558).
 */
export function reapSpool(dir: string = SPOOL_DIR, olderThanMs = 24 * 3_600_000, maxTotalBytes = Number.POSITIVE_INFINITY, now = Date.now()): number {
  let removed = 0;
  try {
    const cutoff = now - olderThanMs;
    const kept: { path: string; mtime: number; bytes: number }[] = [];
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      try {
        const stat = statSync(path);
        if (stat.mtimeMs < cutoff) {
          unlinkSync(path);
          removed += 1;
        } else if (stat.isFile()) {
          kept.push({ path, mtime: stat.mtimeMs, bytes: stat.size });
        }
      } catch {
        // Raced with something else, or not ours to delete. Skip it.
      }
    }
    let total = kept.reduce((sum, file) => sum + file.bytes, 0);
    for (const file of kept.sort((a, b) => a.mtime - b.mtime)) {
      if (total <= maxTotalBytes || now - file.mtime < 10 * 60_000) break;
      try {
        unlinkSync(file.path);
        removed += 1;
        total -= file.bytes;
      } catch {
        // As above.
      }
    }
  } catch {
    // No spool directory yet, which is the ordinary state of a fresh box.
  }
  return removed;
}

/**
 * Session keys name files, so keep them to characters that cannot escape a path —
 * and keep them injective, which the old sanitise-and-truncate was not: an agent
 * UUID plus a Feishu topic conversation id runs 114 characters, the cut at 64 fell
 * before the `-om_…` thread discriminator, and every topic thread of one chat
 * (and the room itself) silently shared a `.cwd`/`.env` — a `cd` in one thread
 * moved every other. The readable prefix stays for whoever lists /tmp; the hash of
 * the *raw* string (separators included, before any stripping) is what guarantees
 * different sessions different files.
 */
function sessionKey(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "");
  if (safe.length === 0) return undefined;
  return `${safe.slice(0, 40)}-${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`;
}

/**
 * Wraps a command so shell state survives to the next call in the same session.
 *
 * A fresh shell per call looks fine until the model runs `cd build`, then `make`,
 * and the second command silently executes somewhere else — the same trap that
 * catches `export`, `source venv/bin/activate`, and `nvm use`. The model has no
 * way to see this happen; it just gets wrong results.
 *
 * Rather than hold a long-lived interactive bash and parse sentinels out of its
 * output — which brings its own hangs and partial-read problems — each call
 * restores the previous working directory and exported environment, runs, and
 * saves them again. An EXIT trap does the saving so state persists even if the
 * command calls `exit`. This covers cwd and exported variables, which is nearly
 * all of the value; shell functions and aliases do not carry over.
 */
/**
 * The daemon's own credential, kept out of the agent's reach.
 *
 * BOXD_TOKEN is what authorises a box request, and it was in the environment every shell
 * command inherited — so an agent could read it and drive the daemon directly, including
 * another agent's desktop. Removing it closes the easy path. It is not airtight: the
 * daemon's own /proc entry still carries it and the agents run as the same user, so this
 * is one lock on a door that is not the boundary. The boundary is the container.
 */
export function withoutBoxToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of SCRUBBED_ENV) delete copy[name];
  return copy;
}

/**
 * The environment a command, job or engine an agent starts here begins from, before the request's
 * own variables and the confinement's state directories go over it.
 *
 * In a container, the container's environment less the credentials below: the container is the
 * wall, and it holds only what docker.ts passed it by name. On the person's own machine (`confine`
 * set: the native environment, INV-1700) the daemon inherited whatever started it — the app's or a
 * terminal's environment, keys included — so a command gets only `minimalEnv` of it (INV-2404), the
 * rule `RunOnHost` follows. What an engine needs arrives in the request, by name (its relay variables).
 */
export function agentEnvironment(parent: NodeJS.ProcessEnv, confine: Confine | undefined): NodeJS.ProcessEnv {
  return confine === undefined ? withoutBoxToken(parent) : minimalEnv(parent);
}

/**
 * Credentials no agent shell has a reason to see.
 *
 * The model API keys matter once the orchestrator runs inside the box: they would
 * otherwise be in the environment of every command an agent runs. Named explicitly
 * rather than matched by pattern, so a token the user deliberately put in the box for
 * the agent to use — a GitHub token, say — still reaches it.
 */
/**
 * How far behind the interactive path the agent's own work runs.
 *
 * 19, because it was measured rather than guessed. Twelve cores, the agent saturating all
 * of them, screenshot latency:
 *
 *   idle                185ms
 *   loaded, no nice     489ms
 *   loaded, nice 10     327ms
 *   loaded, nice 19     189ms
 *
 * The desktop is only busy in bursts, and nice does nothing on an idle box — Linux hands
 * spare time to whoever wants it — so the agent loses almost nothing for the desktop
 * feeling untouched. box-chrome puts itself back at 0: a browser the user is watching is
 * part of the interactive path even though an agent started it.
 */
export const AGENT_NICE = envNumber("BOXD_AGENT_NICE", 19);

export const SCRUBBED_ENV = [
  "BOXD_TOKEN",
  "ANTHROPIC_API_KEY",
  "MINIMAX_CODE_CN_API_KEY",
  "MINIMAX_CODE_GLOBAL_API_KEY",
  "ZHIPU_API_KEY",
  "ZHIPU_GLOBAL_API_KEY",
  "MOONSHOT_API_KEY",
  "MOONSHOT_GLOBAL_API_KEY",
  "SILICONFLOW_API_KEY",
  "SILICONFLOW_GLOBAL_API_KEY",
  "AGENTBOX_API_KEY",
  "AGENTBOX_TOKEN",
];

/** A name a shell may export: what `own` below may name in a script, and nothing that could break out of it. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * `own` is the request's per-command variables (a granted secret, INV-2394/INV-2496), by name only: their values are in
 * the process environment, never in the script. The saved state is restored around them (so a stale export of the same
 * name cannot replace the value) and they are unset before the save, so the session file never holds one.
 */
function wrapForSession(command: string, key: string, explicitCwd?: string, pinned: Record<string, string> = {}, own: readonly string[] = []): string {
  const cwdFile = `/tmp/boxd-session-${key}.cwd`;
  // `.vars`, not the `.env` a daemon before INV-2404 saved (the daemon's whole environment) nor the `.exports` one
  // before INV-2408 saved (what a login shell's profile exported): restoring either would hand a key back.
  const envFile = `/tmp/boxd-session-${key}.vars`;
  // Per-call variables (INV-784) are set again after the saved environment is restored,
  // and left out of the save: the session remembers `cd` and `export`, not which tool
  // call ran last, and a call token that outlived its call would be a wrong record.
  const pinnedNames = Object.keys(pinned);
  const save =
    pinnedNames.length === 0
      ? `export -p > '${envFile}' 2>/dev/null`
      : `export -p 2>/dev/null | grep -Ev '^declare -x (${pinnedNames.join("|")})=' > '${envFile}' 2>/dev/null`;

  const names = own.filter(name => ENV_NAME.test(name) && !pinnedNames.includes(name));
  return [
    `__bs_save() { pwd > '${cwdFile}' 2>/dev/null; ${names.length > 0 ? `unset -v ${names.join(" ")}; ` : ""}${save}; }`,
    `trap __bs_save EXIT`,
    ...names.map((name, index) => `__bs_own${index}="$${name}"`),
    // Restore the environment before the directory, so a saved PWD cannot fight
    // the cd below.
    `[ -f '${envFile}' ] && . '${envFile}' 2>/dev/null`,
    ...names.map((name, index) => `export ${name}="$__bs_own${index}"; unset -v __bs_own${index}`),
    ...pinnedNames.map(name => `export ${name}=${shellQuote(pinned[name] ?? "")}`),
    // An explicit cwd on the request wins over the remembered one.
    explicitCwd
      ? `cd ${shellQuote(explicitCwd)} 2>/dev/null`
      : `__bs_dir=$(cat '${cwdFile}' 2>/dev/null); [ -n "$__bs_dir" ] && [ -d "$__bs_dir" ] && cd "$__bs_dir"`,
    command,
  ].join("\n");
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Runs one command. `pinned` is environment the daemon sets for this call and this call
 * only (the call token and proxy of INV-784): it wins over the request's own `env` and
 * over whatever a session saved last time.
 */
/** How a still-running foreground command becomes a job at `foreground_ms` (INV-1461): the job service's `adopt`. */
export type Adopt = (input: { child: ChildProcess; command: string; head: Buffer }) => JobStartedResult;

/**
 * `confine` is the native box's sandbox (confinement.ts, INV-1700): given, the shell is started
 * inside it or not at all, and a failure that looks like one of its refusals says so.
 */
export function runShell(request: ExecRequest, pinned: Record<string, string> = {}, adopt?: Adopt, confine?: Confine, onSpawn?: (child: ChildProcess) => void): Promise<ExecResult> {
  const command = request.command?.trim();
  if (!command) {
    return Promise.reject(new Error("command must be a non-empty string"));
  }

  const timeoutMs = Math.min(
    request.timeout_ms ?? DEFAULT_TIMEOUT_MS,
    MAX_TIMEOUT_MS
  );

  const key = sessionKey(request.session);
  const script = key ? wrapForSession(command, key, request.cwd, pinned, Object.keys(request.env ?? {})) : command;
  const stdinValue = request.stdin_env !== undefined ? request.env?.[request.stdin_env] : undefined;
  const startIn = key ? undefined : (request.cwd ?? process.env.HOME ?? "/home/box");
  const context = { what: "exec", ...(startIn !== undefined ? { cwd: startIn } : {}), ...(request.actor !== undefined ? { actor: request.actor } : {}), ...(Array.isArray(request.roots) ? { roots: request.roots } : {}) };
  // A login shell in a container (the image's profile); on the person's machine not (INV-2408, agent-shell.ts).
  const bash = agentShell(script, confine === undefined);
  let argv: { command: string; args: string[]; wrapped?: WrappedCommand; env?: Record<string, string> } = { command: "nice", args: ["-n", String(AGENT_NICE), bash.command, ...bash.args] };
  try {
    if (confine !== undefined) argv = confine.wrap(argv.command, argv.args, context);
  } catch (error) {
    return Promise.reject(error);
  }

  return new Promise<ExecResult>(resolve => {
    // Run behind the interactive path. One box shares its CPU between two workloads with
    // very different needs: the desktop, whose latency the user feels directly as
    // "computer use is slow", and whatever the agent is running, which is throughput work.
    // Measured on twelve cores with the agent saturating them: a screenshot went from
    // 185ms to 489ms. A nice value costs the agent nothing while the box is idle and hands
    // the desktop the CPU when it is not.
    //
    // Inherited by everything the command starts, which is the point — the expensive thing
    // is usually a build, not the shell. Not a guarantee: the agent has sudo and could
    // renice itself back. It is the same accident-prevention line as the desktop tokens.
    const child = scopedSpawn(!!onSpawn, argv.command, argv.args, {
      // With a session the script does its own cd; without one, honour the request.
      cwd: startIn,
      env: {
        ...agentEnvironment(process.env, confine),
        // A GUI launched from the shell must land on the agent's own desktop, not
        // on whichever one the daemon happens to default to.
        ...(request.display ? { DISPLAY: `:${request.display}` } : {}),
        ...request.env,
        ...pinned,
        // The native box's state directory (INV-1710) wins: elsewhere the sandbox refuses the write.
        ...argv.env,
      },
      // stdin is a pipe that ends at once, which a reader sees as /dev/null; with `stdin_env` it carries that value first.
      stdio: ["pipe", "pipe", "pipe"],
      // New process group, so a timeout kills the whole tree rather than
      // leaving orphaned children holding the display or a port.
      detached: true,
    });

    onSpawn?.(child);
    // One spool pair per command, named by time and a short random suffix so two
    // concurrent commands cannot collide.
    const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const stdout = new BoundedOutput(spoolDir(), `${runId}.out.log`);
    const stderr = new BoundedOutput(spoolDir(), `${runId}.err.log`);
    let timedOut = false;
    let settled = false;

    child.stdout.on("data", chunk => stdout.push(chunk as Buffer));
    child.stderr.on("data", chunk => stderr.push(chunk as Buffer));
    // The value on stdin, then end of input (INV-2496); a command that never reads it is not an error.
    child.stdin.on("error", () => undefined); child.stdin.end(stdinValue ?? "");

    // How long to wait, after killing, for the pipes to close on their own.
    //
    // Because `close` fires when every inherited stdout/stderr descriptor is closed, not when the
    // command exits — and a descendant can leave the process group (`setsid`, a daemon that
    // double-forks) and keep those descriptors open. The group kill does not reach it, so the
    // request stayed pending long past its own ceiling: measured in a real container, a `setsid sh
    // -c "sleep 30"` held /exec open for the full thirty seconds after the kill at 1.5s.
    //
    // Reaping an escapee properly needs a PID namespace or a cgroup, neither of which is available
    // here without more privilege than this container should have. What is in our control is not
    // waiting for it.
    const DRAIN_GRACE_MS = 2_000;
    let escaped = false;

    // The foreground window (INV-1461): past it the command is not killed but handed to the job
    // service, and the caller gets what it said so far plus the job's id. Everything after this
    // instant goes to the job's log, not here.
    const window = request.foreground_ms !== undefined && adopt !== undefined && request.foreground_ms < timeoutMs ? request.foreground_ms : undefined;
    const handoff = window === undefined || adopt === undefined ? undefined : setTimeout(() => {
      if (settled) return;
      child.stdout.removeAllListeners("data");
      child.stderr.removeAllListeners("data");
      const head = Buffer.concat([Buffer.from(stdout.toString("stdout")), Buffer.from(stderr.toString("stderr"))]);
      let job: JobStartedResult;
      try {
        job = adopt({ child, command, head });
      } catch (error) {
        // At the agent's job limit (INV-1557) it is stopped, not waited on: waiting would hold the turn for the whole timeout.
        if (error instanceof JobLimitError) { settled = true; clearTimeout(timer); killTree(child.pid!); stdout.close(); stderr.close(); resolve({ stdout: stdout.toString("stdout"), stderr: `${stderr.toString("stderr")}\n[stopped after ${Math.round(window! / 1000)}s instead of continuing as a background job: ${error.message}]`, exit_code: 137, timed_out: false, timeout_ms: timeoutMs }); return; }
        stderr.push(Buffer.from(`\n[could not hand the command to the job service: ${error instanceof Error ? error.message : String(error)}; still waiting for it]`));
        child.stdout.on("data", chunk => stdout.push(chunk as Buffer));
        child.stderr.on("data", chunk => stderr.push(chunk as Buffer));
        return;
      }
      settled = true;
      clearTimeout(timer);
      stdout.close();
      stderr.close();
      resolve({ stdout: stdout.toString("stdout"), stderr: stderr.toString("stderr"), exit_code: -1, timed_out: false, timeout_ms: timeoutMs, still_running: job });
    }, window);
    handoff?.unref?.();

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (!stopSupervisor(child.pid!)) process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      setTimeout(() => {
        if (settled) return;
        // Something outlived the kill and is still holding the pipes. Let go of our end and answer
        // now: a caller waiting forever learns nothing, and the timeout it asked for was a promise.
        escaped = true;
        child.stdout.destroy();
        child.stderr.destroy();
        finish(124);
      }, DRAIN_GRACE_MS).unref?.();
    }, timeoutMs);

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (handoff !== undefined) clearTimeout(handoff);
      // Closed before the strings are built, so the notice describes a complete file.
      stdout.close();
      stderr.close();
      const said = stderr.toString("stderr");
      const refused = confine !== undefined && argv.wrapped !== undefined ? confine.violations(argv.wrapped, { exit_code: exitCode, stderr: said }, context) : undefined;
      resolve({
        stdout: stdout.toString("stdout"),
        stderr:
          said +
          (refused !== undefined ? `\n${refused}` : "") +
          (escaped
            ? `\n[the command was killed, but something it started left the process group and is ` +
              `still running — its output is not captured here and it was not stopped]`
            : ""),
        exit_code: exitCode,
        timed_out: timedOut,
        timeout_ms: timeoutMs,
      });
    };

    child.on("error", error => {
      stderr.push(Buffer.from(`failed to spawn: ${error.message}`));
      finish(127);
    });

    // `close` rather than `exit`, so both stdio streams are fully drained.
    child.on("close", code => finish(code ?? (timedOut ? 124 : 1)));
  });
}
