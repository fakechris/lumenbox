/**
 * Who wrote each skill, as the host saw it happen.
 *
 * A skill file is writable by any agent, and its frontmatter can name which agent a schedule runs
 * as — so without a record of authorship, `agent: Ada` in a file Bob wrote is Bob borrowing Ada's
 * permissions (audit 2026-09-01 #2, and the reason the scheduler refused every `agent:` but the
 * default). `authored_by` in the file is what the writer *claims*; this ledger is what the host
 * *observed*: every write that reached a skill directory through a tool, with the agent that
 * made the call. It is a record of what happened and decides nothing: which agent a routine runs
 * as is its own record (routine-binding.ts, INV-3421), written where somebody says so.
 *
 * Shell text selects files for change detection only.
 */

import { existsSync, readFileSync } from "node:fs";
import { DOCKER_WORK } from "./box-paths.ts";
import { appendLine } from "./jsonl.ts";
import { SKILL_FILENAME, SKILLS_DIR } from "./skills.ts";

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
  /** Resolved by the host from the authenticated writer, never from a path in the skill. */
  boxOf?: (agentId: string) => string | undefined;
  /** Told the skill a write made a routine of, where there was none before (routine-written.ts). Set by whoever owns the scheduler, which counts its runs from there. */
  routineBorn: ((slug: string, agentId: string) => void) | undefined;
  /** Told what an agent saved as a skill's own file, so the routine's runner record can follow the agent's request (routine-binding.ts). */
  routineSaved: ((input: { slug: string; agentId: string; agentName: string; content: string; born: boolean }) => void) | undefined;
  /** Reindex a saved schedule before announcing it. True confirms registration as paused. */
  syncSchedule: ((slug: string, agentId: string) => Promise<boolean>) | undefined;
  /** The directories the operator indexed beyond the box's own (`skillRoots`), as the skill cache reads them. Set by whoever owns that cache. */
  indexedRoots: (() => readonly string[]) | undefined;

  /** `path` null keeps no file, for tests. */
  constructor(private readonly path: string | null) {}

  /** Records a tool-path write to `path`, if it is inside a skill. Returns the slug when it was. `content`: what the file now holds; read only for a skill's own file. */
  noteWrite(input: { path: string; agentId: string; agentName: string; tool: string; skills?: string; born?: boolean; content?: string }): string | undefined {
    const slug = skillSlugOf(input.path, input.skills);
    if (slug !== undefined) this.record(slug, input);
    if (slug !== undefined && input.content !== undefined && input.path.endsWith(`/${slug}/${SKILL_FILENAME}`)) {
      this.routineSaved?.({ slug, agentId: input.agentId, agentName: input.agentName, content: input.content, born: input.born === true });
    }
    if (slug !== undefined && input.born === true) this.routineBorn?.(slug, input.agentId);
    return slug;
  }

  /** Candidates for before/after inspection only. */
  noteCommand(input: { command: string; agentId: string; agentName: string; skills?: string }): string[] {
    return skillsWrittenBy(input.command, input.skills);
  }

  private record(slug: string, input: { agentId: string; agentName: string; tool: string }): void {
    if (this.path === null) return;
    appendLine(this.path, JSON.stringify({ slug, boxId: this.boxOf?.(input.agentId), agentId: input.agentId, agentName: input.agentName, tool: input.tool, at: new Date().toISOString() }));
  }
}

/**
 * Who this ledger last showed writing each skill, as the scheduler read it before routines had
 * their own runner records. Read once, when those records are first made for a sandbox
 * (routine-binding-upgrade.ts), and to tell a default runner's history from an agent's own runs.
 */
export function legacyWriters(path: string | null, boxOf: (agentId: string) => string | undefined): (slug: string, boxId: string) => string | undefined {
  const scoped = new Map<string, string>(), legacy = new Map<string, string>();
  if (path !== null && existsSync(path)) {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const record = JSON.parse(line) as Partial<Writer> & { slug?: string; boxId?: string };
        if (typeof record.slug !== "string" || typeof record.agentId !== "string") continue;
        const key = typeof record.boxId === "string" ? JSON.stringify([record.boxId, record.slug]) : undefined;
        const into = key !== undefined ? scoped : legacy, at = key ?? record.slug;
        if (record.tool === "bash") { if (into.get(at) !== record.agentId) into.delete(at); }
        else into.set(at, record.agentId);
      } catch {
        // A torn line costs that record, not the file.
      }
    }
  }
  return (slug, boxId) => {
    const seen = scoped.get(JSON.stringify([boxId, slug]));
    if (seen !== undefined) return seen;
    const old = legacy.get(slug);
    return old !== undefined && boxOf(old) === boxId ? old : undefined;
  };
}
