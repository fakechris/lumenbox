/**
 * Background jobs: the work that outlives a tool call.
 *
 * `/exec` holds an HTTP request and a turn open for as long as the command runs, which
 * is why it has a ceiling — ten minutes is the limit of what can usefully be done while
 * something waits for the answer. Plenty of real work is not like that: a build, a test
 * suite, a dev server that never exits at all, a delegated coding engine chewing through
 * a repository. Those need starting, then asking about.
 *
 * So a job is: start it, get an id, and its output goes to a **file** rather than into a
 * tool result. That file is the second thing this buys. A tool result is truncated to
 * keep a model's context usable, and until now the bytes past the cut simply did not
 * exist anywhere — the truncation notice pointed at nothing. A job's log is complete on
 * disk, and the notice can name a path and a line count that the ordinary file tools
 * then read. Truncation stops being loss.
 *
 * Waiting is explicit and bounded, and can end three ways: the job exited, the text the
 * caller was watching for appeared, or the time ran out. The middle one exists because a
 * server that has printed "listening on 3000" is ready long before it is finished, and
 * waiting for exit would wait forever.
 */

import type { ChildProcess } from "node:child_process";
import { scopedSpawn } from "./scope-supervisor.ts";
import type { Confine } from "./confinement.ts";
import { agentEnvironment } from "./shell-service.ts";
import type { WriteStream } from "node:fs";
import {
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { killTree, readProcessTable, type ProcessRow } from "./process-tree.ts";
import { capRefusal, JobLimitError, jobLimitsFrom, memoryNote, treeResident, type JobLimits } from "./job-limits.ts";
import { CappedLog, logLimitsFrom, pruneLogs, type LogLimits, type PruneResult } from "./log-retention.ts";
import { diskRefusal, outputLimitsFrom, outputRefusal, stopNote, treeWritten, type DiskSpace, type OutputLimits } from "./job-output-guard.ts";
import { agentShell } from "../host/agent-shell.ts";
import type { JobStartedResult, JobStatus, JobWaitRequest, JobWaitResult } from "../protocol/index.ts";

/** Where logs live: inside the work directory, so the file tools and backups can see them. */
export const JOBS_DIR = process.env.BOXD_JOBS_DIR ?? "/home/box/work/.jobs";

/** How much of a log a wait returns inline. The rest is a file read away. */
const TAIL_BYTES = 8_000;

interface Job {
  status: JobStatus;
  pid: number;
  /** Resolved when the process exits; how a wait attaches without polling the OS. */
  finished: Promise<void>;
  /** Written as the log's last line when boxd itself stopped it, saying why (INV-1557). */
  stopNote?: string;
}

/** The shape a caller-minted id must have. */
export const JOB_ID = /^job-[0-9a-f]{8,32}$/;

export class JobService {
  private readonly jobs = new Map<string, Job>();

  /**
   * Reads the jobs directory at start (docs/32 slice two): a `<id>.exit` file is a job that
   * ended while nobody was asking, listed with its exit code; a `<id>.log` with no exit
   * file was running when the daemon last stopped and is listed `interrupted` — its
   * process may be orphaned or gone, and only the log survives. Without this, a boxd
   * restart made every job vanish from `/jobs`, and the host could not tell "finished" from
   * "never existed".
   */
  constructor(private readonly dir: string = JOBS_DIR, private readonly limits: JobLimits = jobLimitsFrom({}), private readonly logLimits: LogLimits = logLimitsFrom({}), private readonly output: OutputLimits = outputLimitsFrom({}), private readonly space: (dir: string) => DiskSpace | undefined = () => undefined) { // boxd passes the real reader; elsewhere (tests, a host) there is no workspace volume to guard
    this.recover();
  }

  /** Refuses a new job for an agent already running as many as one may (INV-1557). */
  private admit(actor: string | undefined): void {
    const running = [...this.jobs.values()].filter(job => job.status.running && job.status.owner === actor).map(job => job.status);
    const refusal = capRefusal(actor, running, this.limits) ?? diskRefusal(this.space(this.dir), this.output);
    if (refusal !== undefined) throw new JobLimitError(refusal);
  }

  /** Every `checkEvery` bytes a job writes: past its output quota, or with the disk below the waterline, it stops (INV-1573). */
  private checkOutput(jobId: string, emitted: number): void {
    const job = this.jobs.get(jobId);
    if (job === undefined || !job.status.running || job.stopNote !== undefined || job.pid <= 1) return;
    const reason = outputRefusal(emitted, this.output) ?? diskRefusal(this.space(this.dir), this.output);
    if (reason === undefined) return;
    job.stopNote = stopNote(reason);
    killTree(job.pid);
  }

  /**
   * Stops each running job whose process tree holds more resident memory than one job may, with
   * the reason as its log's last line (INV-1557). Returns the ids it stopped.
   */
  guardMemory(table: readonly ProcessRow[] = readProcessTable(), resident?: (pid: number) => number): string[] {
    if (this.limits.memoryBytes === 0 || table.length === 0) return [];
    const stopped: string[] = [];
    for (const [jobId, job] of this.jobs) {
      if (!job.status.running || job.pid <= 1) continue;
      const held = treeResident(job.pid, table, resident);
      if (held <= this.limits.memoryBytes) continue;
      job.stopNote = memoryNote(held, this.limits);
      killTree(job.pid, table);
      stopped.push(jobId);
    }
    return stopped;
  }

  /**
   * Removes ended jobs' files past the retention limits, and forgets the jobs it
   * removed (INV-1558). Running jobs are never touched.
   */
  pruneLogs(now?: number): PruneResult {
    const running = new Set([...this.jobs].filter(([, job]) => job.status.running).map(([id]) => id));
    const result = pruneLogs({ jobsDir: this.dir, running, limits: this.logLimits, ...(now !== undefined ? { now } : {}) });
    for (const id of result.removedJobs) this.jobs.delete(id);
    return result;
  }

  /** Prunes at start and every hour for as long as boxd runs; never keeps it alive. */
  watchLogs(everyMs = 60 * 60_000): void {
    const run = () => { try { this.pruneLogs(); } catch { /* next hour */ } };
    run();
    setInterval(run, everyMs).unref?.();
  }

  private readonly lastWritten = new Map<string, number>();

  /**
   * Below the waterline, stops each running job whose tree wrote anything since the last look —
   * to a file as much as to its output, which is how a disk fills (INV-1573). Returns the ids it stopped.
   */
  guardDisk(table: readonly ProcessRow[] = readProcessTable(), written?: (pid: number) => number): string[] {
    const reason = diskRefusal(this.space(this.dir), this.output);
    const stopped: string[] = [];
    for (const [jobId, job] of this.jobs) {
      if (!job.status.running || job.pid <= 1) { this.lastWritten.delete(jobId); continue; }
      const now = treeWritten(job.pid, table, written), before = this.lastWritten.get(jobId);
      this.lastWritten.set(jobId, now);
      if (reason === undefined || before === undefined || now <= before || job.stopNote !== undefined) continue;
      job.stopNote = stopNote(reason);
      killTree(job.pid, table);
      stopped.push(jobId);
    }
    return stopped;
  }

  /** Runs the memory and disk guards every few seconds for as long as boxd runs; never keeps it alive. */
  watchMemory(everyMs = 3_000): void {
    setInterval(() => { try { if (this.limits.memoryBytes !== 0) this.guardMemory(); this.guardDisk(); } catch { /* a /proc read racing an exit is the next tick's */ } }, everyMs).unref?.();
  }

  private recover(): void {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    const done = new Set(names.filter(name => name.endsWith(".exit")).map(name => name.slice(0, -".exit".length)));
    const sidecars = new Set(names.filter(name => name.endsWith(".rc")).map(name => name.slice(0, -".rc".length)));
    for (const name of names) {
      if (!name.endsWith(".log")) continue;
      const jobId = name.slice(0, -".log".length);
      if (!JOB_ID.test(jobId)) continue;
      const logPath = join(this.dir, name);
      let status: JobStatus;
      if (done.has(jobId)) {
        try {
          const exit = JSON.parse(readFileSync(join(this.dir, `${jobId}.exit`), "utf8")) as Partial<JobStatus>;
          status = {
            job_id: jobId,
            command: exit.command ?? "",
            running: false,
            exit_code: exit.exit_code ?? 1,
            started_at: exit.started_at ?? "",
            ...(exit.ended_at !== undefined ? { ended_at: exit.ended_at } : {}),
            log_path: logPath,
            log_bytes: 0,
          };
        } catch {
          continue;
        }
      } else {
        let startedAt = "";
        try {
          startedAt = statSync(logPath).birthtime.toISOString();
        } catch {
          // Unknown start is still a job.
        }
        // The child's own sidecar: the job ended after boxd stopped watching, and this is
        // how it ended. Only its absence means "interrupted".
        let exitCode: number | undefined;
        if (sidecars.has(jobId)) {
          const raw = Number(readFileSync(join(this.dir, `${jobId}.rc`), "utf8").trim());
          if (Number.isInteger(raw)) exitCode = raw;
        }
        status =
          exitCode === undefined
            ? { job_id: jobId, command: "", running: false, interrupted: true, started_at: startedAt, log_path: logPath, log_bytes: 0 }
            : { job_id: jobId, command: "", running: false, exit_code: exitCode, started_at: startedAt, log_path: logPath, log_bytes: 0 };
      }
      this.jobs.set(jobId, { status, pid: -1, finished: Promise.resolve() });
    }
  }

  /** Writes `<id>.exit` beside the log, atomically, so a later daemon can settle the job. */
  private writeExit(status: JobStatus): void {
    const path = join(this.dir, `${status.job_id}.exit`);
    try {
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(
        temp,
        JSON.stringify({
          job_id: status.job_id,
          command: status.command,
          exit_code: status.exit_code,
          started_at: status.started_at,
          ended_at: status.ended_at,
        })
      );
      renameSync(temp, path);
    } catch {
      // The log still says what happened; a missing exit file reads as interrupted, which is
      // honest about what the daemon could not record.
    }
  }

  /**
   * Starts a command detached and answers immediately.
   *
   * The shell is the same one `/exec` uses — same nice value, same new process group,
   * same scrubbed environment — because a job is an exec that nobody is waiting on,
   * not a different kind of execution with different rules.
   */
  start(input: {
    command: string;
    cwd?: string;
    env?: Record<string, string>;
    display?: number;
    nice: number;
    scrubbedEnv: NodeJS.ProcessEnv;
    /** A caller-minted id; the same id twice returns the running job instead of a second one. */
    jobId?: string;
    onSpawn?: (child: ChildProcess) => void;
    /** Called once when the job has ended, however it ended. Errors in it are the caller's. */
    onSettled?: () => void;
    /** Who asked (`agent:<id>`), for the per-agent limit and so the host can stop an agent's jobs by owner. */
    actor?: string;
    /** The native box's sandbox (INV-1700): the job starts inside it, or is refused before anything is recorded. */
    confine?: Confine;
  }): JobStartedResult {
    mkdirSync(this.dir, { recursive: true });
    if (input.jobId !== undefined) {
      if (!JOB_ID.test(input.jobId)) throw new Error(`job_id must match ${JOB_ID}`);
      const existing = this.jobs.get(input.jobId);
      if (existing !== undefined) {
        return { job_id: input.jobId, pid: existing.pid, log_path: existing.status.log_path };
      }
    }
    const cwd = input.cwd ?? process.env.HOME ?? "/home/box";
    // A login shell in a container; on the person's machine not, so their profile does not run (INV-2408, agent-shell.ts).
    const inner = agentShell('"$1"', input.confine === undefined);
    const shell = ["-n", String(input.nice), "/bin/bash", "-c", `${inner.command} ${inner.args.join(" ")}; rc=$?; printf %s "$rc" > "$2.tmp" && mv -f "$2.tmp" "$2"; exit "$rc"`, "job", input.command];
    // Wrapped before admission, so a refused job takes no slot and leaves no log.
    const confined = input.confine?.wrap("nice", shell, { what: "job", cwd, ...(input.actor !== undefined ? { actor: input.actor } : {}) });
    this.admit(input.actor);
    const jobId = input.jobId ?? `job-${randomUUID().slice(0, 8)}`;
    const logPath = join(this.dir, `${jobId}.log`);
    const log = createWriteStream(logPath, { flags: "a" });

    // The child shell writes the exit code itself, beside the log, after the command ends.
    // boxd's own `<id>.exit` is the full record, but boxd writes it from the `exit` event —
    // and a boxd that restarted while the job ran gets no such event, so the job used to
    // come back `interrupted` with its outcome unknown even though the process finished
    // fine and its log was complete. The sidecar survives boxd because the process that
    // writes it is the one that knows the answer (Argus's detached workers do the same).
    // Command and paths ride as arguments, not interpolated, so quoting cannot break it.
    const rcPath = join(this.dir, `${jobId}.rc`);
    const child = scopedSpawn(!!input.onSpawn,
      confined?.command ?? "nice",
      [...(confined?.args ?? shell), rcPath],
      {
        cwd,
        env: {
          ...agentEnvironment(input.scrubbedEnv, input.confine),
          ...(input.display !== undefined ? { DISPLAY: `:${input.display}` } : {}),
          ...input.env,
          // The native box's state directory (INV-1710) wins: elsewhere the sandbox refuses the write.
          ...confined?.env,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }
    );

    input.onSpawn?.(child);
    return this.track(child, jobId, input.command, logPath, log, input.onSettled, 0, input.actor);
  }

  /**
   * A command that was started in the foreground and is still running when its caller stops
   * waiting (INV-1461): it becomes a job from here on. What it has said so far is written at the
   * head of the log, so the file reads as the whole output; its exit, when it comes, is recorded
   * like any job's. The process is not touched — the caller's timer, not this, was what would
   * have killed it.
   */
  adopt(input: { child: ChildProcess; command: string; head: Buffer; onSettled?: () => void; actor?: string }): JobStartedResult {
    this.admit(input.actor);
    mkdirSync(this.dir, { recursive: true });
    const jobId = `job-${randomUUID().slice(0, 8)}`;
    const logPath = join(this.dir, `${jobId}.log`);
    const log = createWriteStream(logPath, { flags: "a" });
    if (input.head.length > 0) log.write(input.head);
    return this.track(input.child, jobId, input.command, logPath, log, input.onSettled, input.head.length, input.actor);
  }

  private track(child: ChildProcess, jobId: string, command: string, logPath: string, log: WriteStream, onSettled: (() => void) | undefined, head = 0, actor?: string): JobStartedResult {
    // Both streams into one file, interleaved as they arrive: a build's errors belong
    // beside the step that produced them, and two files would lose that ordering.
    // Through a ceiling: the head on disk, the end kept and written when the job ends (INV-1558).
    const sink = new CappedLog(log, this.logLimits, head, { every: this.output.checkEvery, onEmitted: emitted => this.checkOutput(jobId, emitted) });
    child.stdout?.pipe(sink, { end: false });
    child.stderr?.pipe(sink, { end: false });

    const status: JobStatus = {
      job_id: jobId,
      command,
      running: true,
      started_at: new Date().toISOString(),
      log_path: logPath,
      log_bytes: head,
      ...(actor !== undefined ? { owner: actor } : {}),
      ...(child.pid !== undefined ? { pid: child.pid } : {}),
    };

    // Resolved when the log is *on disk*, not when the process exited.
    //
    // The difference is not theoretical: a wait resolving on `close` alone returned a
    // tail that was missing the command's last output, because the pipe into the file
    // had not flushed yet. Anyone waiting for a job and then reading its tail would see
    // work that had already happened as not having happened — the exact failure this
    // whole file exists to prevent. So the ending is announced after `finish`.
    const finished = new Promise<void>(resolve => {
      const settle = (code: number, note?: string) => {
        status.running = false;
        status.exit_code = code;
        status.ended_at = new Date().toISOString();
        this.writeExit(status);
        try {
          onSettled?.();
        } catch {
          // The job's record does not depend on whoever asked to hear about its end.
        }
        sink.flushTail();
        if (note !== undefined) log.write(note);
        log.end();
        log.on("finish", () => resolve());
        // A stream that somehow never finishes must not wedge a wait forever.
        const guard = setTimeout(() => resolve(), 2_000);
        guard.unref?.();
      };
      child.on("close", code => {
        const note = this.jobs.get(jobId)?.stopNote;
        if (code === null || note !== undefined) status.exitUnknown = true;
        settle(code ?? 1, note);
      });
      child.on("error", error => settle(127, `failed to start: ${error.message}\n`));
    });

    this.jobs.set(jobId, { status, pid: child.pid ?? -1, finished });
    return { job_id: jobId, pid: child.pid ?? -1, log_path: logPath };
  }

  list(): JobStatus[] {
    return [...this.jobs.values()].map(job => this.withSize(job.status));
  }

  get(jobId: string): JobStatus | undefined {
    const job = this.jobs.get(jobId);
    return job === undefined ? undefined : this.withSize(job.status);
  }

  /** Stops a job and everything it started. Idempotent: a second kill is not an error. */
  kill(jobId: string): JobStatus | undefined {
    const job = this.jobs.get(jobId);
    if (job === undefined) return undefined;
    if (job.status.running) {
      // Its group, and what `timeout`/`setsid` moved out of it (INV-1556). Gone already is fine: the close handler records the ending.
      job.status.exitUnknown = true;
      killTree(job.pid);
    }
    return this.withSize(job.status);
  }

  async wait(request: JobWaitRequest): Promise<JobWaitResult | undefined> {
    const job = this.jobs.get(request.job_id);
    if (job === undefined) return undefined;
    const timeoutMs = Math.min(request.timeout_ms ?? 60_000, 600_000);

    const deadline = new Promise<"timeout">(resolve => {
      const timer = setTimeout(() => resolve("timeout"), timeoutMs);
      timer.unref?.();
    });
    const exited = job.finished.then(() => "exited" as const);

    let reason: JobWaitResult["reason"];
    if (request.until !== undefined && request.until !== "") {
      // Polled rather than watched: the log is being written by a pipe we do not own,
      // and a 250ms poll on a file we already stat for its size costs nothing next to
      // the process it is watching.
      const matched = this.pollFor(job.status.log_path, request.until, timeoutMs);
      reason = await Promise.race([exited, matched, deadline]);
    } else {
      reason = await Promise.race([exited, deadline]);
    }

    return {
      ...this.withSize(job.status),
      reason,
      tail: String(this.tail(job.status.log_path)),
    };
  }

  private pollFor(path: string, needle: string, timeoutMs: number): Promise<"matched"> {
    return new Promise(resolve => {
      const started = Date.now();
      const tick = () => {
        if (Date.now() - started > timeoutMs) return;
        // Only the tail is searched, which is where a "ready" line just appeared. A
        // needle that scrolled past long ago is history, not news.
        if (this.tail(path, needle)) return resolve("matched");
        const timer = setTimeout(tick, 250);
        timer.unref?.();
      };
      tick();
    });
  }

  private withSize(status: JobStatus): JobStatus {
    try {
      return { ...status, log_bytes: statSync(status.log_path).size };
    } catch {
      return { ...status };
    }
  }

  /** The last of a log, read straight from disk so a restart does not lose it. */
  private tail(path: string, needle?: string): string | boolean {
    try {
      if (!existsSync(path)) return needle === undefined ? "" : false;
      const size = statSync(path).size;
      const from = Math.max(0, size - TAIL_BYTES);
      const fd = openSync(path, "r");
      try {
        const buffer = Buffer.alloc(size - from);
        readSync(fd, buffer, 0, buffer.length, from);
        const text = buffer.toString("utf8");
        return needle === undefined ? text : text.includes(needle);
      } finally {
        closeSync(fd);
      }
    } catch {
      return needle === undefined ? "" : false;
    }
  }
}
