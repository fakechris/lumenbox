/**
 * How full the filesystem holding the home is (INV-2338). Everything an organisation keeps — the
 * transcripts, the messages, the ledgers that only grow, the deliverables' copies — is under
 * `AGENTBOX_HOME`, and a volume that fills stops the server writing them, audit lines included
 * (docs/111 §3). So the server reads the volume's fullness every few minutes, never per request,
 * and an Admin is told on Settings → Team past 85% and in red past 95%, with what is taking the
 * room; past 95% a log line says so too. Members are never shown it (the route is the Admin's).
 * A percentage alone says one thing about a 20Gi state volume, where 5% is 1 GiB, and another
 * about a 1 TB laptop disk, where 5% is 50 GB (INV-2364): each level also needs little room left
 * in bytes, and the notice says which kind of volume it is so the page names the right remedy.
 */
import { statfsSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

/** What `fs.statfsSync` answers, as much of it as is read here: block size, total blocks, free blocks, free blocks an unprivileged writer may use. */
export interface StatfsLike { bsize: number; blocks: number; bfree: number; bavail: number }
export type Statfs = (path: string) => StatfsLike;

export const DISK_WARN = 0.85;
export const DISK_CRITICAL = 0.95;
/** Below these many bytes left, as well as past the percentage, is each level: on the 20Gi state volume as shipped the percentage decides (85% leaves 3 GiB, 95% 1 GiB); on a large disk the bytes do. */
export const DISK_WARN_FREE = 20 * 1024 ** 3;
export const DISK_CRITICAL_FREE = 2 * 1024 ** 3;
/** Read every ten minutes: a volume does not fill from 85% to 100% in less, and a statfs per request would be a call per request for nothing. */
export const DISK_CHECK_MS = 10 * 60_000;
/** The walk that finds what takes the room stops here, so a home with millions of files costs a bounded pass; the sizes are then at least this much. */
const WALK_LIMIT = 200_000;

export type DiskLevel = "ok" | "warn" | "critical";
/** What holds the home: a Kubernetes claim an Admin can grow, or this computer's own disk. */
export type DiskVolume = "kubernetes" | "local";

/** What an Admin is shown: how full, how much is left, and the home's largest entries. */
export interface DiskNotice {
  level: Exclude<DiskLevel, "ok">;
  volume: DiskVolume;
  percent: number;
  usedBytes: number;
  freeBytes: number;
  totalBytes: number;
  largest: { name: string; bytes: number }[];
  /** The walk stopped at its limit: the sizes are lower bounds. */
  partial?: true;
  checkedAt: string;
}

/** Used over what a writer can reach, as `df` counts it: the blocks reserved for root are neither. */
export function diskUse(stat: StatfsLike): { level: DiskLevel; fraction: number; usedBytes: number; freeBytes: number; totalBytes: number } {
  const used = Math.max(0, stat.blocks - stat.bfree), usable = used + stat.bavail;
  const fraction = usable > 0 ? used / usable : 0;
  const freeBytes = stat.bavail * stat.bsize;
  const level: DiskLevel = fraction >= DISK_CRITICAL && freeBytes < DISK_CRITICAL_FREE ? "critical"
    : fraction >= DISK_WARN && freeBytes < DISK_WARN_FREE ? "warn" : "ok";
  return { level, fraction, usedBytes: used * stat.bsize, freeBytes, totalBytes: usable * stat.bsize };
}

/** The home's top-level entries by size, largest first, counted without following links. */
export async function largestEntries(home: string, top = 5): Promise<{ largest: { name: string; bytes: number }[]; partial: boolean }> {
  let seen = 0;
  const sizeOf = async (path: string): Promise<number> => {
    if (++seen > WALK_LIMIT) return 0;
    const stat = await lstat(path).catch(() => undefined);
    if (stat === undefined) return 0;
    if (!stat.isDirectory()) return stat.size;
    const names = await readdir(path).catch(() => [] as string[]);
    let total = 0;
    for (const name of names) total += await sizeOf(join(path, name));
    return total;
  };
  const names = await readdir(home).catch(() => [] as string[]);
  const sized: { name: string; bytes: number }[] = [];
  for (const name of names) sized.push({ name, bytes: await sizeOf(join(home, name)) });
  sized.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  return { largest: sized.slice(0, top).filter(entry => entry.bytes > 0), partial: seen > WALK_LIMIT };
}

export interface DiskWatchOptions {
  statfs?: Statfs;
  /** What holds the home; the server knows its backend, so the reading never guesses it. */
  volume?: DiskVolume;
  log?: (line: string) => void;
  now?: () => number;
}

/** The last reading of the home's volume; `notice()` is what the Team pane shows, and nothing below 85%. */
export class DiskWatch {
  private last: DiskNotice | undefined;
  private level: DiskLevel = "ok";
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly statfs: Statfs;
  private readonly volume: DiskVolume;
  private readonly log: (line: string) => void;
  private readonly now: () => number;

  constructor(private readonly home: string, options: DiskWatchOptions = {}) {
    this.statfs = options.statfs ?? (path => statfsSync(path));
    this.volume = options.volume ?? "local";
    this.log = options.log ?? (() => {});
    this.now = options.now ?? Date.now;
  }

  /** One reading. A volume that cannot be read is not a full one: it says so in the log and keeps the last reading. */
  async check(): Promise<DiskNotice | undefined> {
    let use: ReturnType<typeof diskUse>;
    try { use = diskUse(this.statfs(this.home)); } catch (error) {
      this.log(`disk: cannot read the volume holding ${this.home}: ${error instanceof Error ? error.message : String(error)}`);
      return this.last;
    }
    const percent = Math.round(use.fraction * 1000) / 10;
    if (use.level === "critical" && this.level !== "critical") this.log(`disk: the volume holding ${this.home} is ${percent}% full (${use.freeBytes} bytes left); writes will start failing — free space or grow the volume (docs/108 §2.4)`);
    else if (use.level === "warn" && this.level === "ok") this.log(`disk: the volume holding ${this.home} is ${percent}% full`);
    else if (use.level === "ok" && this.level !== "ok") this.log(`disk: the volume holding ${this.home} has room again (${percent}% full, ${use.freeBytes} bytes left)`);
    this.level = use.level;
    if (use.level === "ok") { this.last = undefined; return undefined; }
    const { largest, partial } = await largestEntries(this.home);
    const { level, usedBytes, freeBytes, totalBytes } = use;
    this.last = { level: level as DiskNotice["level"], volume: this.volume, percent, usedBytes, freeBytes, totalBytes, largest, ...(partial ? { partial: true as const } : {}), checkedAt: new Date(this.now()).toISOString() };
    return this.last;
  }

  notice(): DiskNotice | undefined { return this.last; }

  /** Reads now and then every `everyMs`; the timer never keeps the process alive. */
  start(everyMs = DISK_CHECK_MS): this {
    void this.check();
    this.timer = setInterval(() => { void this.check(); }, everyMs);
    this.timer.unref();
    return this;
  }

  stop(): void { if (this.timer !== undefined) clearInterval(this.timer); this.timer = undefined; }
}
