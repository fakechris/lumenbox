/**
 * What a skill file becomes when an agent's tool call writes it (INV-2654, docs/29).
 *
 * The host sees every write an agent makes into a skill through a tool — the same sight the
 * provenance ledger is built on (skill-provenance.ts) — and two rules are kept there, in code,
 * because a sentence in the prompt was the only thing keeping them:
 *
 * **A routine an agent creates starts by being watched.** When a write makes a routine — the file
 * was not there, or was a skill with no schedule and no trigger — and says no `mode:`, the host
 * writes `mode: observe` into it. The file then says what it does, the automations page shows it,
 * and a person (or the agent, when it was asked for one that acts) sets `mode: auto`.
 *
 * **An agent's write never changes how a standing routine acts by leaving a line out.** A routine
 * that was already there keeps the mode it had: a rewrite that drops `mode: observe` is still
 * observing, and one with no mode — written by a person, shipped in a template, or on disk since
 * before this rule — still runs. That is also the whole of the upgrade: nothing about how a file is
 * read has changed, absent still means auto, and only a write that happens from now on is stamped.
 *
 * **An agent's write never makes a routine urgent** (INV-2643). `urgency: urgent` takes a routine's events past the
 * daily allowance of unprompted messages and lets them cut off other background work (event-intake.ts): a person's to
 * grant, in the file. A write that adds the line to a routine that did not have it loses the line, and its author is
 * told; one that keeps a line a person put there keeps it.
 *
 * **A routine that is made is said to the scheduler** (INV-2689). The same reading of a write — a routine where there
 * was none — is when a routine's own count of runs starts (routine-end.ts), so a routine written under the name of one
 * that is gone is not held to the old one's `max_runs`. A rewrite of a routine that is there starts nothing again.
 *
 * A template's setup turn is not this: what it writes is stamped with the template and paused
 * (template.ts), and a person turns it on.
 *
 * The hole is the provenance ledger's own: a write through the shell is seen by reading the
 * command for a skill path, and the file is read before and after. A write the host cannot see —
 * a background job, an engine working in the box by itself — is not stamped.
 */

import { posix } from "node:path";
import { DOCKER_WORK } from "./box-paths.ts";
import { urgencyOf } from "./event-urgency.ts";
import { NO_END_NOTE } from "./routine-end.ts";
import { reportTargetProblem } from "./routine-resolve.ts";
import { skillSlugOf } from "./skill-provenance.ts";
import { authoringHints, parseSkillFile, SKILL_FILENAME, skillFrom } from "./skills.ts";
import { rewriteFrontmatter, stampTemplateWrite } from "./template.ts";
import type { SkillProvenance } from "./skill-provenance.ts";
import type { ToolOutcome } from "./tool-outcome.ts";

export async function scheduleReceipt(
  provenance: Partial<Pick<SkillProvenance, "syncSchedule" | "boxOf">> | undefined, slug: string | undefined, agentId: string, checkPaused: boolean, path: string, content: string, text: string,
): Promise<ToolOutcome> {
  if (!slug || !path.endsWith(`/${slug}/${SKILL_FILENAME}`)) return { text };
  const { meta } = parseSkillFile(content);
  if (!meta.schedule?.trim()) return { text };
  const boxId = provenance?.boxOf?.(agentId);
  const registered = await provenance?.syncSchedule?.(slug, agentId).catch(() => false);
  if (!checkPaused || meta.paused !== "true" || registered === undefined) {
    return boxId ? { text, routineReceipt: { slug, boxId } } : { text };
  }
  return { text: text + (registered ? " The scheduler discovered it paused; the app posted a receipt." :
    " Paused registration could not be verified. Do not report it as registered. Check the indexed file for schedule errors and retry verification in Automations."),
    routineReceipt: { slug, registered, ...(boxId ? { boxId } : {}) } };
}

const said = (meta: Record<string, string>, key: string): string | undefined => meta[key]?.trim() || undefined;
const isRoutine = (meta: Record<string, string>): boolean => said(meta, "schedule") !== undefined || said(meta, "trigger") !== undefined;

/**
 * A routine written where the scheduler will never read it: under `.lumenbox/skills/` beside the box's skills directory.
 * A directory the operator indexed (`skillRoots`, read by the skill cache after the box's own) is read, so a write there passes.
 */
export function unindexedRoutine(path: string, skills: string, content: string, indexedRoots: () => readonly string[] | undefined = () => []): ToolOutcome | undefined {
  const misplaced = `${posix.dirname(skills)}/.lumenbox/skills/`;
  const resolved = posix.normalize(path.replace(/^~\/work\//, `${DOCKER_WORK}/`));
  const absolute = resolved.startsWith("/") ? resolved : `${posix.dirname(skills)}/${resolved}`;
  const relative = resolved.startsWith(misplaced) ? resolved.slice(misplaced.length) : resolved.startsWith(".lumenbox/skills/") ? resolved.slice(".lumenbox/skills/".length) : "";
  const slug = /^([^/.][^/]*)\/SKILL\.md$/.exec(relative)?.[1];
  if (!slug || !isRoutine(parseSkillFile(content).meta)) return undefined;
  // Asked only for a write that would be refused.
  if ((indexedRoots() ?? []).some(root => absolute.startsWith(`${posix.normalize(root).replace(/\/+$/, "")}/`))) return undefined;
  const destination = `${skills}/${slug}/${SKILL_FILENAME}`;
  return { text: `Routine not registered: ${path} is not indexed. Write it to ${destination} instead.`,
    isError: true, routineReceipt: { slug, registered: false, destination } };
}
/** Whether writing `content` over `prior` (undefined: there was no file) makes a routine: one is there after, and none was before. */
function registrable(content: string) {
  const { meta } = parseSkillFile(content);
  return isRoutine(meta) && !reportTargetProblem(meta.deliver, meta.paused?.trim() === "true");
}
export const makesRoutine = (prior: string | undefined, content: string): boolean =>
  registrable(content) && (prior === undefined || !registrable(prior));

/**
 * The content to keep for a skill file an agent wrote over `prior` (undefined: there was none), and
 * what its author is told. Pure: the same file in gives the same file out.
 */
export function routineAsWritten(prior: string | undefined, content: string): { content: string; note?: string } {
  const calm = withoutNewUrgency(prior, content);
  if (calm !== undefined) {
    const rest = routineAsWritten(prior, calm);
    return { content: rest.content, note: [URGENCY_NOTE, rest.note].filter(Boolean).join(" ") };
  }
  const meta = parseSkillFile(content).meta;
  if (!isRoutine(meta) || said(meta, "mode") !== undefined) return { content };
  if (!makesRoutine(prior, content)) {
    const kept = said(parseSkillFile(prior!).meta, "mode");
    return kept === undefined ? { content } : { content: rewriteFrontmatter(content, { set: { mode: kept } }) };
  }
  const schedule = said(meta, "schedule");
  const endless = schedule !== undefined && !/^@at\b/i.test(schedule) && ["until", "max_runs", "for"].every(key => said(meta, key) === undefined);
  return {
    content: rewriteFrontmatter(content, { set: { mode: "observe" } }),
    note: "This routine starts in `mode: observe`, which the host wrote into the file: each time it comes due is recorded on the automations page and nothing runs. " +
      "It acts once its mode is `auto` — a person switches that there, or write it yourself when they asked for a routine that acts from the start." + (endless ? ` ${NO_END_NOTE}` : ""),
  };
}

const URGENCY_NOTE =
  "The host took `urgency: urgent` out of the file: it lets a routine's events past the daily allowance and cut off other background work, " +
  "so a person sets it — tell them the line to add to this file if these events should take attention.";

/** The file without an `urgency: urgent` this write added; undefined when it added none. */
function withoutNewUrgency(prior: string | undefined, content: string): string | undefined {
  if (urgencyOf(parseSkillFile(content).meta.urgency) !== "urgent") return undefined;
  if (prior !== undefined && urgencyOf(parseSkillFile(prior).meta.urgency) === "urgent") return undefined;
  return rewriteFrontmatter(content, { drop: ["urgency"] });
}

/**
 * What the author of a skill file is told about it: `note` as the rules above left it, unless the file will not load
 * (INV-3469). A write that succeeded and a skill that loads are two facts, and the host knows both here: the reading
 * is the loader's own (`skillFrom`), so the sentence is the one the skills page shows. A file that will not load is
 * never said to have started anything; what the host did to the file (the urgency line it took out) is still said.
 * A file that loads is told what the loader noted about it, when it noted anything.
 */
export function noteAsLoaded(slug: string, content: string, note: string | undefined): string | undefined {
  const parsed = parseSkillFile(content), read = skillFrom(slug, parsed);
  if (!("problem" in read)) {
    // What the skills page shows for this file (INV-3470), and the wording hints the loader keeps for a file stamped
    // `authored_by`: this write is an agent's whether or not the file says so. Advice: nothing here stops anything.
    const hints = parsed.meta.authored_by ? [] : authoringHints(parsed).map(hint => `${slug}: ${hint}`);
    const advice = [...(read.note?.split("\n") ?? []), ...hints];
    const said = advice.length > 0 ? `The host loads this file and notes (advice, nothing is refused):\n${advice.map(line => `- ${line}`).join("\n")}` : undefined;
    return [note, said].filter(Boolean).join("\n\n") || undefined;
  }
  const unloaded = `The file is written, and the host does not load it as it stands: ${read.problem}\n` +
    "Until that is fixed it is not in the skill index, and no schedule or trigger in it fires.";
  return note?.startsWith(URGENCY_NOTE) ? `${URGENCY_NOTE} ${unloaded}` : unloaded;
}

/** Whether a path is a skill's own file in the box whose skills are `skills`. */
const isSkillFile = (path: string, skills: string): boolean => skillSlugOf(path, skills) !== undefined && path.endsWith(`/${SKILL_FILENAME}`);

/**
 * A tool's write of `content` to `path`, as the host keeps it, and whether it makes a routine (`born`). In a template's
 * setup turn the template's stamp; otherwise the routine rules above. `prior` is read only when it decides something.
 */
export async function skillFileAsWritten(
  write: { path: string; content: string; skills: string; templateSetup?: string },
  prior: () => Promise<string | undefined>
): Promise<{ content: string; note: string; born: boolean; repaired?: true }> {
  if (!isSkillFile(write.path, write.skills)) return { content: write.content, note: "", born: false };
  const meta = parseSkillFile(write.content).meta, routine = isRoutine(meta), urgent = urgencyOf(meta.urgency) === "urgent" && write.templateSetup === undefined;
  const before = routine || urgent ? await prior() : undefined, born = routine && makesRoutine(before, write.content);
  const kept = write.templateSetup !== undefined ? { content: stampTemplateWrite(write.content, write.templateSetup) }
    : !urgent && (!routine || said(meta, "mode") !== undefined) ? { content: write.content }
    : routineAsWritten(before, write.content);
  const slug = skillSlugOf(write.path, write.skills)!;
  const repaired = !born && before !== undefined && before !== kept.content && meta.paused === "true" && said(meta, "schedule") !== undefined
    && "problem" in skillFrom(slug, parseSkillFile(before)) && "skill" in skillFrom(slug, parseSkillFile(kept.content));
  const note = noteAsLoaded(slug, kept.content, kept.note);
  return { content: kept.content, note: note !== undefined ? `\n\n${note}` : "", born, ...(repaired ? { repaired: true } : {}) };
}

/** Just enough of a box to read a skill file and put it back. */
interface SkillFiles {
  readFile(path: string): Promise<{ content: string }>;
  writeFile(path: string, content: string): Promise<unknown>;
}

const read = (box: SkillFiles, path: string): Promise<string | undefined> => box.readFile(path).then(file => file.content, () => undefined);

/**
 * The same rules for a shell command that looks like it writes skills (`slugs`, as the provenance
 * ledger attributed them). Call before the command runs; the function returned is called after it,
 * puts back any routine file the rules change, says which of them it made a routine of (`born`), and gives what to tell the author.
 */
export async function shellSkillWrites(box: SkillFiles, skills: string, slugs: readonly string[], born?: (slug: string) => void, saved?: (slug: string, content: string, born: boolean) => void): Promise<() => Promise<string>> {
  const paths = slugs.map(slug => `${skills}/${slug}/${SKILL_FILENAME}`);
  const before = await Promise.all(paths.map(path => read(box, path)));
  return async () => {
    const notes: string[] = [];
    for (const [index, path] of paths.entries()) {
      const now = await read(box, path);
      if (now === undefined || now === before[index]) continue;
      const kept = routineAsWritten(before[index], now);
      const { meta } = parseSkillFile(kept.content);
      const invalid = reportTargetProblem(meta.deliver, meta.paused?.trim() === "true");
      if (invalid && isRoutine(meta)) notes.push(`Routine not registered: ${path}. ${invalid}`);
      else {
        // The command was this agent's: what it left in the file is its request, as a tool's write is (INV-3421).
        const made = makesRoutine(before[index], now);
        saved?.(slugs[index]!, kept.content, made);
        if (made) born?.(slugs[index]!);
      }
      const put = kept.content === now ? undefined : await box.writeFile(path, kept.content).then(() => undefined, (error: unknown) => (error instanceof Error ? error.message : String(error)));
      if (put !== undefined) notes.push(`The host could not keep ${path} as a new routine should start (${put}): write \`mode: observe\` into it yourself.`);
      else { const note = noteAsLoaded(slugs[index]!, kept.content, kept.note); if (note !== undefined) notes.push(note); }
    }
    return notes.length > 0 ? `\n\n${notes.join("\n")}` : "";
  };
}
