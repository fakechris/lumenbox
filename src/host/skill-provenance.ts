/**
 * Who wrote each skill, as the host saw it happen.
 *
 * A skill file is writable by any agent, and its frontmatter can name which agent a schedule runs
 * as — so without a record of authorship, `agent: Ada` in a file Bob wrote is Bob borrowing Ada's
 * permissions (audit 2026-09-01 #2, and the reason the scheduler refused every `agent:` but the
 * default). `authored_by` in the file is what the writer *claims*; this ledger is what the host
 * *observed*: every write that reached a skill directory through a tool, with the agent that
 * made the call. The scheduler consults it to let an agent run its own skill as itself, and only
 * that.
 *
 * Shell text selects files for change detection only. It cannot establish authorship.
 * A legacy command guess by somebody other than the recorded writer invalidates the attribution until a
 * new observed write. One by the writer changes nothing: written or not, the skill is still theirs (INV-3416).
 */

import { existsSync, readFileSync } from "node:fs";
import { DOCKER_WORK } from "./box-paths.ts";
import { appendLine } from "./jsonl.ts";
import { SKILLS_DIR } from "./skills.ts";

export interface Writer {
  agentId: string;
  agentName: string;
  tool: string;
  at: string;
}

/**
 * The skill a path belongs to, or undefined when it is not under the skills directory — the box's,
 * `skillsDir(box)` (INV-1719). `~/work` is the work volume only on the image: on a host box `~` is
 * the person's own home, so it is not read as the box's.
 */
export function skillSlugOf(path: string, dir: string = SKILLS_DIR): string | undefined {
  const normalised = dir === SKILLS_DIR ? path.replace(/^~\/work\//, `${DOCKER_WORK}/`) : path;
  if (!normalised.startsWith(`${dir}/`)) return undefined;
  const slug = normalised.slice(dir.length + 1).split("/")[0];
  return slug === undefined || slug === "" ? undefined : slug;
}

const SKILL_PATH = new RegExp(`(?:~/work|${DOCKER_WORK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})/skills/([A-Za-z0-9._-]+)`, "g");
const WRITE_SHAPED = /(>|>>|\btee\b|\bcp\b|\bmv\b|\bsed\s+-i|\binstall\b|\brsync\b|\bln\b|\btouch\b|\bcat\s*<<|\bgit\s+(checkout|pull|clone|apply))/;

/** The skills a shell command looks like it writes to, in the box whose skills are `dir`. Coarse on purpose; see the module note. */
export function skillsWrittenBy(command: string, dir: string = SKILLS_DIR): string[] {
  if (!WRITE_SHAPED.test(command)) return [];
  const slugs = new Set<string>();
  const pattern = dir === SKILLS_DIR ? SKILL_PATH : new RegExp(`${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([A-Za-z0-9._-]+)`, "g");
  for (const match of command.matchAll(pattern)) slugs.add(match[1]!);
  return [...slugs];
}

export class SkillProvenance {
  private readonly writers = new Map<string, Writer>();
  private readonly scoped = new Map<string, Writer>();
  private readonly legacy = new Map<string, Writer>();
  /** Resolved by the host from the authenticated writer, never from a path in the skill. */
  boxOf?: (agentId: string) => string | undefined;
  /** Told the skill a write made a routine of, where there was none before (routine-written.ts). Set by whoever owns the scheduler, which counts its runs from there. */
  routineBorn: ((slug: string, agentId: string) => void) | undefined;
  pausedSchedule: ((slug: string, agentId: string) => Promise<boolean>) | undefined;
  /** The directories the operator indexed beyond the box's own (`skillRoots`), as the skill cache reads them. Set by whoever owns that cache. */
  indexedRoots: (() => readonly string[]) | undefined;

  /** `path` null keeps no file, for tests. */
  constructor(private readonly path: string | null) {
    if (path === null || !existsSync(path)) return;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const record = JSON.parse(line) as Partial<Writer> & { slug?: string; boxId?: string };
        if (typeof record.slug === "string" && typeof record.agentId === "string") {
          const key = typeof record.boxId === "string" ? JSON.stringify([record.boxId, record.slug]) : undefined;
          if (record.tool === "bash") {
            const drop = (from: Map<string, Writer>, at: string) => { if (from.get(at)?.agentId !== record.agentId) from.delete(at); };
            drop(this.writers, record.slug);
            if (key) drop(this.scoped, key);
            else drop(this.legacy, record.slug);
            continue;
          }
          this.writers.set(record.slug, {
            agentId: record.agentId,
            agentName: record.agentName ?? record.agentId,
            tool: record.tool ?? "?",
            at: record.at ?? "",
          });
          if (key) this.scoped.set(key, this.writers.get(record.slug)!);
          else this.legacy.set(record.slug, this.writers.get(record.slug)!);
        }
      } catch {
        // A torn line costs that record, not the file.
      }
    }
  }

  /** Records a tool-path write to `path`, if it is inside a skill. Returns the slug when it was. */
  noteWrite(input: { path: string; agentId: string; agentName: string; tool: string; skills?: string; born?: boolean }): string | undefined {
    const slug = skillSlugOf(input.path, input.skills);
    if (slug !== undefined) this.record(slug, input);
    if (slug !== undefined && input.born === true) this.routineBorn?.(slug, input.agentId);
    return slug;
  }

  /** Candidates for before/after inspection only. */
  noteCommand(input: { command: string; agentId: string; agentName: string; skills?: string }): string[] {
    return skillsWrittenBy(input.command, input.skills);
  }

  /** The last agent seen writing this skill, or undefined when no tool-path write was ever seen. */
  writerOf(slug: string, boxId?: string): Writer | undefined {
    if (boxId === undefined) return this.writers.get(slug);
    const scoped = this.scoped.get(JSON.stringify([boxId, slug]));
    if (scoped) return scoped;
    // Old ledgers only recorded the latest writer. Do not infer an earlier grant.
    const legacy = this.legacy.get(slug);
    return legacy && this.boxOf?.(legacy.agentId) === boxId ? legacy : undefined;
  }

  private record(slug: string, input: { agentId: string; agentName: string; tool: string }): void {
    const writer: Writer = {
      agentId: input.agentId,
      agentName: input.agentName,
      tool: input.tool,
      at: new Date().toISOString(),
    };
    this.writers.set(slug, writer);
    const boxId = this.boxOf?.(writer.agentId);
    if (boxId) this.scoped.set(JSON.stringify([boxId, slug]), writer);
    else this.legacy.set(slug, writer);
    if (this.path !== null) appendLine(this.path, JSON.stringify({ slug, boxId, ...writer }));
  }
}
