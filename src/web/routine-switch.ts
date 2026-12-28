/**
 * Turning a routine on or off, or setting how it may act: the page's "Turn on" / "Pause" and mode buttons
 * (`POST /api/schedules/resume|pause|mode`) and `PATCH /api/v1/routines/{id}` (INV-2264) both go through here, so a
 * routine has one way off and one way back whoever presses it.
 *
 * A paused routine is one frontmatter line of its SKILL.md in the box the routine lives in; turning it on or off is that
 * line. An installation may hold several boxes, each with a routine of the same slug (INV-2754): the switch is told which
 * box, or finds the one routine of that slug the caller can see, and never picks one of two by its slug. Turning it on also clears the host's own pause (INV-1665), and is refused while the file still has a
 * placeholder nobody filled in, because a run would then act on the placeholder.
 */

import type { Orchestrator } from "../host/orchestrator.ts";
import { parseSchedule } from "../host/schedule-time.ts";
import { skillsDir } from "../host/box-paths.ts";
import { versionOf } from "../host/files.ts";
import { unrecorded } from "./admin-act.ts";
import type { WriteAdminAct } from "../host/admin-ledger.ts";
import { apiError } from "./api-error.ts";

import type { BoxClient } from "../box/client.ts";
import { parseSkillFile, skillFrom, SKILL_FILENAME } from "../host/skills.ts";
import { rewriteFrontmatter, unresolvedPlaceholders } from "../host/template.ts";
import type { ErrorCode } from "../i18n/server-errors.ts";

export type RoutineChange = { paused: boolean } | { mode: "off" | "observe" | "auto" };

export interface RoutineSwitchDeps {
  /** The box a routine lives in, where its file is; undefined while it is not connected. */
  box(boxId: string): Pick<BoxClient, "readFile" | "writeFile"> | undefined;
  /** That box's skills directory (`skillsDir`). */
  dir(boxId: string): string;
  /** The host's own pause of this routine, in this box, cleared by turning it on (schedule.ts `resume`, INV-2756). */
  resume(routine: { slug: string; boxId: string }, by: string): void;
  /** Read that box's skills again, so the scheduler sees the file as it now is. */
  refresh(boxId: string): Promise<unknown>;
}

/** A routine as the scheduler lists it (schedule.ts `status`): no `boxId` is the installation's own box. */
export type RoutinePlace = { slug: string; boxId?: string | undefined };

/**
 * The box of the routine a press means, out of the routines the caller can see: the one named, or the only one of that
 * slug. Two of one slug and no box named is refused rather than guessed (INV-2754).
 */
export function routineBox(seen: readonly RoutinePlace[], slug: string, asked: string | undefined, ownBoxId: string): { ok: true; boxId: string } | { ok: false; status: number; code: ErrorCode; vars: Record<string, string> } {
  const boxes = [...new Set(seen.filter(entry => entry.slug === slug).map(entry => entry.boxId ?? ownBoxId).filter(id => asked === undefined || id === asked))];
  if (boxes.length === 1) return { ok: true, boxId: boxes[0]! };
  return boxes.length === 0 ? { ok: false, status: 404, code: "routine-unknown", vars: { slug } } : { ok: false, status: 409, code: "routine-ambiguous", vars: { slug } };
}

export type RoutineSwitched = { ok: true; paused?: boolean; mode?: string } | { ok: false; status: number; code: ErrorCode; vars?: Record<string, string> };

/** Both controls change the same skill file. Reindex only after its write has completed. */
async function persistRoutine<T>(box: Pick<BoxClient, "writeFile">, path: string, updated: string, refresh: () => Promise<T>): Promise<T> {
  await box.writeFile(path, updated);
  return refresh();
}

/** `by`: who pressed it, as the record names them ("the operator" for the installation's own credential). */
export async function switchRoutine(deps: RoutineSwitchDeps, { slug, boxId }: { slug: string; boxId: string }, change: RoutineChange, by: string): Promise<RoutineSwitched> {
  const box = deps.box(boxId);
  if (box === undefined) return { ok: false, status: 400, code: "no-box" };
  if (!/^[A-Za-z0-9._-]+$/.test(slug)) return { ok: false, status: 400, code: "skill-slug-invalid" };
  const path = `${deps.dir(boxId)}/${slug}/${SKILL_FILENAME}`;
  try {
    const existing = await box.readFile(path);
    const content = existing.content ?? "";
    const resumed = "paused" in change && !change.paused;
    if (resumed) {
      deps.resume({ slug, boxId }, by); // a host pause clears with the file's (INV-1665), this box's only (INV-2756)
      const left = unresolvedPlaceholders(content);
      if (left.length > 0) return { ok: false, status: 409, code: "skill-placeholders", vars: { slug, left: left.map(id => `{${id}}`).join(", ") } };
    }
    const updated = "mode" in change ? rewriteFrontmatter(content, { set: { mode: change.mode } })
      : resumed ? rewriteFrontmatter(content, { drop: ["paused"] }) : rewriteFrontmatter(content, { set: { paused: "true" } });
    await persistRoutine(box, path, updated, () => deps.refresh(boxId));
    return "mode" in change ? { ok: true, mode: change.mode } : { ok: true, paused: change.paused };
  } catch (error) {
    return { ok: false, status: 404, code: "skill-read-failed", vars: { path, detail: error instanceof Error ? error.message : String(error) } };
  }
}

/**
 * The page's buttons, `POST /api/schedules/resume|pause|mode` with `{ slug, boxId?, mode? }`: `seen` is the page's own list
 * of routines (those in boxes the caller may read), so a press reaches only a routine the page could have shown.
 */
export async function switchFromPage(deps: RoutineSwitchDeps, route: string, body: Record<string, unknown>, seen: readonly RoutinePlace[], ownBoxId: string, by: string): Promise<RoutineSwitched & { boxId?: string }> {
  const slug = String(body.slug ?? "").trim(), mode = route.endsWith("/mode") ? String(body.mode ?? "") : undefined;
  if (mode !== undefined && mode !== "off" && mode !== "observe" && mode !== "auto") return { ok: false, status: 400, code: "routine-mode" };
  const place = routineBox(seen, slug, typeof body.boxId === "string" && body.boxId !== "" ? body.boxId : undefined, ownBoxId);
  if (!place.ok) return place;
  const switched = await switchRoutine(deps, { slug, boxId: place.boxId }, mode !== undefined ? { mode } : { paused: !route.endsWith("/resume") }, by);
  return switched.ok ? { ...switched, boxId: place.boxId } : switched;
}

type EditorAccess = { mayReadBox(id: string): boolean; mayReadAgent(id: string): boolean; canDrive(id: string): boolean };

/** Edit the indexed local skill in place. Never recreate a missing routine or copy another root into this box. */
export async function routineEditor(host: Orchestrator, access: EditorAccess, body: Record<string, unknown>, record: WriteAdminAct) {
  const { boxId, slug } = body;
  const missing = { status: 404, body: apiError("routine-unknown", { slug: String(slug) }) };
  const stale = { status: 409, body: apiError("routine-edit-stale") };
  const invalid = { status: 400, body: apiError("routine-edit-invalid") };
  if (typeof boxId !== "string" || typeof slug !== "string" || !/^[\w.-]+$/.test(slug) || slug === "." || slug === ".." || !access.mayReadBox(boxId)) return missing;
  const place = host.registry.boxById(boxId), box = host.boxClientById(boxId);
  if (!place || !box) return { status: 409, body: apiError("no-box") };
  const root = skillsDir(place), path = `${root}/${slug}/${SKILL_FILENAME}`;
  const index = host.skillsFor(boxId);
  const current = await index.readFresh();
  if (!current?.skills.some(s => s.path === path && s.schedule && s.origin !== "organisation")) return missing;
  const row = (await host.scheduler.status()).find(r => r.slug === slug && (r.boxId ?? host.registry.box.id) === boxId);
  if (!row?.runnerId || !access.mayReadAgent(row.runnerId) || !access.canDrive(row.runnerId)) return missing;
  const file = await box.readFile(path).catch(() => undefined);
  if (!file?.content || file.truncated) return { status: 409, body: apiError("routine-unreadable", { slug }) };
  const content = file.content, parsed = parseSkillFile(content), version = versionOf(content);
  if (!parsed.meta.schedule || parsed.meta.schedule !== row.schedule) return stale;
  const timing = parseSchedule(parsed.meta.schedule);
  if (body.edit === undefined) return { status: 200, body: {
    onceAt: "schedule" in timing ? timing.schedule.at : undefined, ended: row.ended,
    version, name: row.name, instruction: parsed.body, schedule: row.schedule, runnerId: row.runnerId,
    notify: parsed.meta.deliver_when, mode: row.mode, paused: row.paused, timezone: row.timezone,
  } };
  if (body.version !== version || body.runnerId !== row.runnerId) return stale;
  const { name, instruction, schedule, notify, mode } = body;
  if (typeof name !== "string" || !name.trim() || /[\r\n]/.test(name) || typeof instruction !== "string" || !instruction.trim()
    || typeof schedule !== "string" || !schedule.trim() || /[\r\n]/.test(schedule)) return invalid;
  const set: Record<string, string> = {};
  if (name !== row.name) set.name = name.includes('"') ? `'${name}'` : `"${name}"`;
  if (schedule !== row.schedule) set.schedule = `"${schedule}"`;
  if (notify !== undefined && notify !== parsed.meta.deliver_when) {
    if (!row.deliver || (notify !== "always" && notify !== "changed")) return invalid;
    set.deliver_when = notify;
  }
  if (mode !== undefined && mode !== row.mode) {
    if (mode !== "observe" && mode !== "auto") return invalid;
    set.mode = mode;
  }
  const rewritten = rewriteFrontmatter(content, { set });
  const priorBody = parseSkillFile(rewritten).body;
  const start = rewritten.lastIndexOf(priorBody);
  if (!priorBody || start < 0) return invalid;
  const updated = rewritten.slice(0, start) + instruction.trim() + "\n";
  const next = parseSkillFile(updated), check = skillFrom(slug, next, [], root);
  if ("problem" in check || !check.skill.schedule || check.skill.name !== name || next.meta.schedule !== schedule || next.body !== instruction.trim()) return invalid;
  for (const key of new Set([...Object.keys(parsed.meta), ...Object.keys(next.meta)])) {
    if (!Object.hasOwn(set, key) && parsed.meta[key] !== next.meta[key]) return invalid;
  }
  const refused = unrecorded(record, { act: "routine.edit", box: boxId, subject: slug, agentId: row.runnerId, before: version, after: versionOf(updated) });
  if (refused) return refused;
  try {
    const loaded = await persistRoutine(box, path, updated, () => index.readFresh());
    if (!loaded?.skills.some(s => s.path === path && s.schedule && s.name === name) || (await box.readFile(path)).content !== updated) return stale;
    return { status: 200, body: { ok: true } };
  } catch {
    return { status: 409, body: apiError("routine-edit-unknown") };
  }
}
