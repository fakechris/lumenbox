/**
 * A skill that has to be running whenever the box is (docs/93 §2b).
 *
 * A schedule fires a turn when a clock says so, and a missed window is not caught up. That is
 * right for a morning brief and wrong for a listener: the box restarts, the process is gone, and
 * the next hour is the next time anything notices. Two lines say which kind a skill is.
 *
 * - `on_boot` runs once each time the box connects — a reboot, a recreate, an image upgrade —
 *   and must finish. It repairs what the volume holds. It does not start a turn.
 * - `daemon` is a process the host keeps running inside the box. It is started on that same
 *   connect, and started again when it has exited (`restart: always`, the default). `restart: no`
 *   starts it once per connect and leaves it.
 *
 * Both lines live in SKILL.md, which is on the work volume, so the declaration survives the
 * image. The program has to as well. A line that names neither `$LUMENBOX_TOOLS`,
 * `$LUMENBOX_WORK`, `~/.config`, nor a script in the skill's own directory is refused when the
 * skill is read: a bare `dws event listen` is true only until the next upgrade.
 *
 * The host holds one lock per skill, `$LUMENBOX_TOOLS/state/<slug>/daemon.lock`, around the
 * daemon. A process that outlived the daemon inside the box still holds it, so a second start
 * does not run a second copy; a new container holds nothing, so the same line starts again.
 * The daemon is started after `on_boot` has exited 0 for this connect: the boot line is what
 * puts the program back.
 *
 * A box's own skill is supervised. An organisation skill is not: published to everybody it would
 * start a process in every box. A host box is the person's own computer and is not supervised
 * from here.
 */

const KEPT_VOLUME = /\$\{?(?:LUMENBOX_WORK|LUMENBOX_TOOLS)(?![A-Za-z0-9_])/;
/** `~/.config`, the other place a rebuild keeps (docs/12 §1). A hyphen is not a boundary: `~/.config-old` is a different directory. */
const KEPT_CONFIG = /(~|\$HOME|\$\{HOME\}|\/home\/box)\/\.config(?:\/|(?![\w.-]))/;
const SLUG = /^[a-z0-9][a-z0-9._-]*$/;

/** How long `on_boot` may take. It repairs an install; it does not stay up. */
export const ON_BOOT_TIMEOUT_MS = 60_000;
/** How often a connected box is looked at for a daemon that has exited. */
export const RESIDENCE_EVERY_MS = 30_000;

export interface Residence {
  reportsProgress?: boolean;
  onBoot?: string;
  daemon?: string;
  /** `always` starts a daemon again after it exits. `no` starts it once each time the box connects. */
  restart: "always" | "no";
}

/**
 * Whether a residence line names something an image update keeps.
 *
 * The work volume and `~/.config` by name, or a script in the skill's own directory — a relative
 * path, not an absolute one and not a climb out. A bare command names whatever the image put on
 * `PATH`, which the next image does not have.
 */
export function keptResidenceLine(line: string): boolean {
  if (KEPT_VOLUME.test(line) || KEPT_CONFIG.test(line)) return true;
  if (/(^|[\s"'=])(\/|~)/.test(line)) return false;
  const tokens = line.split(/[\s;&|()<>`]+/).map(token => token.replace(/^["']+|["']+$/g, ""));
  if (tokens.some(token => token.split("/").includes(".."))) return false;
  return tokens.some(token => token.startsWith("./") || /^[A-Za-z0-9_.-]+\.(?:sh|bash)$/.test(token) || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*[A-Za-z0-9_-]$/.test(token));
}

/** `on_boot`, `daemon` and `restart` read from a skill, or why they cannot be. */
export function residenceFrom(slug: string, meta: Record<string, string>): { residence?: Residence } | { problem: string } {
  const onBoot = meta.on_boot?.trim() || undefined;
  const daemon = meta.daemon?.trim() || undefined;
  const restartText = meta.restart?.trim() || undefined;
  if (onBoot === undefined && daemon === undefined && restartText === undefined) return {};
  if (restartText !== undefined && daemon === undefined) return { problem: `${slug}: restart is how a daemon is brought back, and this skill has no daemon:.` };
  if (restartText !== undefined && restartText !== "always" && restartText !== "no") {
    return { problem: `${slug}: restart must be "always" or "no", not "${restartText}".` };
  }
  const unkept = (key: string, line: string) =>
    `${slug}: ${key} must run something a reboot and an image update keep — a script in this skill's directory (scripts/listen.sh), ` +
    `or a program under $LUMENBOX_TOOLS or $LUMENBOX_WORK, or state under ~/.config. "${line}" names none of those, so it would be gone after the next upgrade.`;
  if (onBoot !== undefined && !keptResidenceLine(onBoot)) return { problem: unkept("on_boot", onBoot) };
  if (daemon !== undefined && !keptResidenceLine(daemon)) return { problem: unkept("daemon", daemon) };
  return { residence: { ...(meta.progress_report === "offsets" ? { reportsProgress: true } : {}), ...(onBoot !== undefined ? { onBoot } : {}), ...(daemon !== undefined ? { daemon } : {}), restart: restartText === "no" ? "no" : "always" } };
}

/**
 * A bare `listen.sh` names a file in the skill directory, and a shell will not run it: a name
 * with no slash is looked up on `PATH`. `./listen.sh` is that same file, after the `cd` below.
 */
export function residenceLine(line: string): string {
  const trimmed = line.trim();
  if (/^[A-Za-z0-9_.-]+\.(?:sh|bash)(?:\s|$)/.test(trimmed)) return `./${trimmed}`;
  return line;
}

/** The line as the box runs it: in the skill's directory, with the work and tools directories named and its state directory made. */
export function residenceCommand(line: string, place: { work: string; tools: string; root: string }, slug: string): string {
  return `cd '${place.root}/${slug}' && export LUMENBOX_WORK='${place.work}' LUMENBOX_TOOLS='${place.tools}' && mkdir -p "$LUMENBOX_TOOLS/state/${slug}" && ${residenceLine(line)}`;
}

/** The daemon line under the skill's lock, so a second start finds the first still holding it. */
export function supervisedDaemon(slug: string, line: string): string {
  return `exec flock -n "$LUMENBOX_TOOLS/state/${slug}/daemon.lock" sh -c '${line.replace(/'/g, `'\\''`)}'`;
}

/** Exit 0 when the lock is free, 1 when a live process holds it. */
export function daemonLockProbe(slug: string): string {
  return `flock -n "$LUMENBOX_TOOLS/state/${slug}/daemon.lock" -c true`;
}

/** Who a residence job is started as. Not `agent:`, so it is not one agent's job slot. */
export function residenceActor(slug: string): string {
  return `host:residence:${slug}`;
}

type ServiceJob = { running: boolean; owner?: string; job_id?: string };

export interface ResidenceBox {
  exec(command: string, options?: { timeoutMs?: number; actor?: string }): Promise<{ exit_code: number }>;
  startJob(command: string, options?: { actor?: string }): Promise<{ job_id: string }>;
  killJob?(id: string): Promise<unknown>;
  jobs(): Promise<{ jobs: readonly ServiceJob[] }>;
}

/** Just enough of a skill. Only local declarations may manage a service. */
export interface ResidenceSkill {
  slug: string;
  path: string;
  origin?: "organisation";
  paused?: boolean;
  mode?: "off" | "observe" | "auto";
  residence?: Residence;
}

export function residenceIntent(skill: ResidenceSkill): "run" | "stop" | "hold" {
  if (!skill.residence || skill.origin === "organisation") return "hold";
  if (skill.mode === "off" || skill.mode === "observe") return skill.residence.daemon ? "stop" : "hold";
  return skill.paused ? "hold" : "run";
}

export interface ResidencePlace {
  work: string;
  tools: string;
}

export interface SkillResidenceDeps {
  client: (boxId: string) => ResidenceBox | undefined;
  skills: (boxId: string) => Promise<readonly ResidenceSkill[]>;
  place: (boxId: string) => ResidencePlace;
  kind: (boxId: string) => string | undefined;
  boxes: () => readonly string[];
  log: (line: string) => void;
  now?: () => number;
}

/**
 * Starts what a box's skills declared, when the box connects, and again when a daemon has exited.
 *
 * One reconcile at a time per box. `on_boot` is retried until it exits 0 for this connect, and a
 * daemon that fails to start waits longer each time, up to five minutes, so a broken line does
 * not start a process every few seconds.
 */
export class SkillResidence {
  private readonly generation = new Map<string, number>();
  /** `box/slug` → the connection, directory and boot line that succeeded. */
  private readonly booted = new Map<string, string>();
  /** `box/slug` → the connect a `restart: no` daemon was started on. */
  private readonly started = new Map<string, number>();
  private readonly attempts = new Map<string, { at: number; count: number }>();
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(private readonly deps: SkillResidenceDeps) {}

  /** The box just connected. A new connect runs `on_boot` again and may start `restart: no` again. */
  connected(boxId: string): void {
    this.generation.set(boxId, (this.generation.get(boxId) ?? 0) + 1);
    void this.reconcile(boxId);
  }

  /** Looks at one box now. A box that has not connected, or is the person's own computer, is left alone. */
  reconcile(boxId: string): Promise<void> {
    const previous = this.inflight.get(boxId) ?? Promise.resolve();
    const run = previous.then(() => this.once(boxId), () => this.once(boxId));
    this.inflight.set(boxId, run);
    return run;
  }

  /** Looks at every box on a timer. The timer does not keep the process alive. */
  watch(everyMs = RESIDENCE_EVERY_MS): void {
    const timer = setInterval(() => {
      for (const boxId of this.deps.boxes()) void this.reconcile(boxId);
    }, everyMs);
    timer.unref?.();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private cooled(key: string): boolean {
    const attempt = this.attempts.get(key);
    if (attempt === undefined) return true;
    const wait = Math.min(5 * 60_000, 10_000 * 2 ** Math.min(attempt.count - 1, 5));
    return this.now() - attempt.at >= wait;
  }

  private attempted(key: string): void {
    const attempt = this.attempts.get(key);
    this.attempts.set(key, { at: this.now(), count: (attempt?.count ?? 0) + 1 });
  }

  private async once(boxId: string): Promise<void> {
    if (this.deps.kind(boxId) === "host") return;
    const generation = this.generation.get(boxId) ?? 0;
    if (generation === 0) return;
    const client = this.deps.client(boxId);
    if (client === undefined) return;
    let skills: readonly ResidenceSkill[];
    try {
      skills = await this.deps.skills(boxId);
    } catch (error) {
      this.deps.log(`residence: ${boxId}: skills could not be read (${text(error)})`);
      return;
    }
    const residents = skills.flatMap(skill => skill.residence && residenceIntent(skill) !== "hold"
      ? [{ ...skill, residence: { ...skill.residence } }] : []);
    if (residents.length === 0) return;
    let listed: { jobs: readonly ServiceJob[] };
    try {
      listed = await client.jobs();
    } catch (error) {
      this.deps.log(`residence: ${boxId}: jobs could not be listed (${text(error)})`);
      return;
    }
    const place = this.deps.place(boxId);
    for (const skill of residents) await this.apply(boxId, generation, client, place, skill, listed.jobs);
  }

  // Listing jobs and probing the lock can outlive a connection or a local declaration.
  private async current(boxId: string, generation: number, client: ResidenceBox, skill: ResidenceSkill): Promise<boolean> {
    try {
      const latest = (await this.deps.skills(boxId)).find(candidate => candidate.slug === skill.slug);
      return this.generation.get(boxId) === generation && this.deps.client(boxId) === client
        && this.deps.kind(boxId) !== "host" && latest !== undefined && residenceIntent(latest) === residenceIntent(skill)
        && latest.path === skill.path && latest.residence?.onBoot === skill.residence?.onBoot
        && latest.residence?.daemon === skill.residence?.daemon && latest.residence?.restart === skill.residence?.restart;
    } catch (error) {
      this.deps.log(`residence: ${boxId}: cannot verify ${skill.slug} before acting (${text(error)})`);
      return false;
    }
  }

  private async apply(
    boxId: string,
    generation: number,
    client: ResidenceBox,
    place: ResidencePlace,
    skill: ResidenceSkill,
    jobs: readonly ServiceJob[],
  ): Promise<void> {
    const residence = skill.residence;
    if (residence === undefined) return;
    if (!SLUG.test(skill.slug)) {
      this.deps.log(`residence: ${boxId} ${skill.slug}: the directory name is not a slug, so nothing is started`);
      return;
    }
    const where = { ...place, root: parentDir(skill.path) };
    const actor = residenceActor(skill.slug);
    // An off declaration is durable. Only target jobs observed on this connection,
    // never a PID or a job discovered by matching command text. A kill is a request,
    // not evidence of exit. The next listing can retry any survivor.
    if (residenceIntent(skill) === "stop") {
      for (const job of jobs) {
        if (!job.running || job.owner !== actor) continue;
        if (!client.killJob || !job.job_id) {
          this.deps.log(`residence: ${boxId} ${skill.slug}: cannot address the running job to stop it`);
          continue;
        }
        if (!await this.current(boxId, generation, client, skill)) return;
        try {
          await client.killJob(job.job_id);
          this.deps.log(`residence: ${boxId} ${skill.slug}: stop requested for ${job.job_id}`);
        } catch (error) {
          this.deps.log(`residence: ${boxId} ${skill.slug}: stop failed (${text(error)})`);
        }
      }
      return;
    }
    const id = `${boxId}/${skill.slug}`;
    if (residence.onBoot !== undefined) {
      const bootId = JSON.stringify([generation, skill.path, residence.onBoot]);
      if (this.booted.get(id) !== bootId) {
        const bootKey = `boot:${id}:${generation}`;
        if (!this.cooled(bootKey) || !await this.current(boxId, generation, client, skill)) return;
        // A replacement can change the volume even if it fails. The old preparation no longer proves readiness.
        this.booted.delete(id);
        await this.boot(boxId, bootKey, client, where, skill.slug, residence.onBoot, actor, bootId);
        if (this.booted.get(id) !== bootId) return;
      }
    }
    if (residence.daemon === undefined) return;
    // The wait belongs to this connect. A reboot does not keep the previous connect's backoff.
    const key = `daemon:${boxId}/${skill.slug}:${generation}`;
    if (jobs.some(job => job.running === true && job.owner === actor)) {
      this.attempts.delete(key);
      return;
    }
    if (residence.restart === "no" && this.started.get(id) === generation) return;
    if (!this.cooled(key)) return;
    let held: number;
    try {
      held = (await client.exec(residenceCommand(daemonLockProbe(skill.slug), where, skill.slug), { timeoutMs: 10_000, actor })).exit_code;
    } catch (error) {
      this.attempted(key);
      this.deps.log(`residence: ${boxId} ${skill.slug}: the daemon lock could not be looked at (${text(error)})`);
      return;
    }
    // Exit 1 is flock's "already held". Anything else — free, or flock itself missing — starts.
    if (held === 1) {
      this.attempts.delete(key);
      return;
    }
    if (!await this.current(boxId, generation, client, skill)) return;
    try {
      await client.startJob(residenceCommand(supervisedDaemon(skill.slug, residenceLine(residence.daemon)), where, skill.slug), { actor });
      this.started.set(id, generation);
      this.attempted(key);
      this.deps.log(`residence: ${boxId} ${skill.slug}: daemon started`);
    } catch (error) {
      this.attempted(key);
      this.deps.log(`residence: ${boxId} ${skill.slug}: daemon did not start (${text(error)})`);
    }
  }

  private async boot(boxId: string, key: string, client: ResidenceBox, where: { work: string; tools: string; root: string }, slug: string, line: string, actor: string, bootId: string): Promise<void> {
    const id = `${boxId}/${slug}`;
    let code: number;
    try {
      code = (await client.exec(residenceCommand(line, where, slug), { timeoutMs: ON_BOOT_TIMEOUT_MS, actor })).exit_code;
    } catch (error) {
      this.attempted(key);
      this.deps.log(`residence: ${boxId} ${slug}: on_boot could not run (${text(error)})`);
      return;
    }
    if (code === 0) {
      this.booted.set(id, bootId);
      this.attempts.delete(key);
      this.deps.log(`residence: ${boxId} ${slug}: on_boot finished`);
      return;
    }
    this.attempted(key);
    this.deps.log(`residence: ${boxId} ${slug}: on_boot exited ${code}; it is tried again`);
  }
}

function parentDir(path: string): string {
  const parts = path.split("/");
  parts.pop();
  parts.pop();
  return parts.join("/") || "/";
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
