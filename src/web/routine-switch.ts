/**
 * Turning a routine on or off, or setting how it may act: the page's "Turn on" / "Pause" and mode buttons
 * (`POST /api/schedules/resume|pause|mode`) and `PATCH /api/v1/routines/{id}` (INV-2264) both go through here, so a
 * routine has one way off and one way back whoever presses it.
 *
 * A paused routine is one frontmatter line of its SKILL.md in the installation's own box; turning it on or off is that
 * line. Turning it on also clears the host's own pause (INV-1665), and is refused while the file still has a
 * placeholder nobody filled in, because a run would then act on the placeholder.
 */

import type { BoxClient } from "../box/client.ts";
import { SKILL_FILENAME } from "../host/skills.ts";
import { rewriteFrontmatter, unresolvedPlaceholders } from "../host/template.ts";
import type { ErrorCode } from "../i18n/server-errors.ts";

export type RoutineChange = { paused: boolean } | { mode: "off" | "observe" | "auto" };

export interface RoutineSwitchDeps {
  /** The installation's own box, where its routines' files are; undefined while it has none. */
  box(): Pick<BoxClient, "readFile" | "writeFile"> | undefined;
  /** That box's skills directory (`skillsDir`). */
  dir(): string;
  /** The host's own pause, cleared by turning the routine on (schedule.ts `resume`). */
  resume(slug: string, by: string): void;
  /** Read the skills again, so the scheduler sees the file as it now is. */
  refresh(): Promise<unknown>;
}

export type RoutineSwitched = { ok: true; paused?: boolean; mode?: string } | { ok: false; status: number; code: ErrorCode; vars?: Record<string, string> };

/** `by`: who pressed it, as the record names them ("the operator" for the installation's own credential). */
export async function switchRoutine(deps: RoutineSwitchDeps, slug: string, change: RoutineChange, by: string): Promise<RoutineSwitched> {
  const box = deps.box();
  if (box === undefined) return { ok: false, status: 400, code: "no-box" };
  if (!/^[A-Za-z0-9._-]+$/.test(slug)) return { ok: false, status: 400, code: "skill-slug-invalid" };
  const path = `${deps.dir()}/${slug}/${SKILL_FILENAME}`;
  try {
    const existing = await box.readFile(path);
    const content = existing.content ?? "";
    const resumed = "paused" in change && !change.paused;
    if (resumed) {
      deps.resume(slug, by); // a host pause clears with the file's (INV-1665)
      const left = unresolvedPlaceholders(content);
      if (left.length > 0) return { ok: false, status: 409, code: "skill-placeholders", vars: { slug, left: left.map(id => `{${id}}`).join(", ") } };
    }
    const updated = "mode" in change ? rewriteFrontmatter(content, { set: { mode: change.mode } })
      : resumed ? rewriteFrontmatter(content, { drop: ["paused"] }) : rewriteFrontmatter(content, { set: { paused: "true" } });
    await box.writeFile(path, updated);
    await deps.refresh();
    return "mode" in change ? { ok: true, mode: change.mode } : { ok: true, paused: change.paused };
  } catch (error) {
    return { ok: false, status: 404, code: "skill-read-failed", vars: { path, detail: error instanceof Error ? error.message : String(error) } };
  }
}
