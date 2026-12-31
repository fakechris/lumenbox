/**
 * The release walk split across CI jobs (INV-3539), and judged as one walk again.
 *
 * A walk is several groups of steps, each on a server of its own: the main conversation, then the scenarios that change the
 * installation or preseed its work. The full walk runs these independent fixtures alongside the intact main conversation. In CI `--part=1/2` walks
 * the main conversation up to the step marked `partStart` and then the other groups; `--part=2/2` walks the main conversation
 * from that step on, on a fresh server. So nothing from that step on may need what an earlier step left behind.
 *
 * A part cannot tell that a step is in neither, so each writes what it walked (`--summary`) and `aggregateParts` checks the
 * two together: every step, in every language, walked in one part and only one.
 */
export const PARTS = 2;
export const LANGS = ["zh", "en"];
const own = step => step.sidechatFixture || step.budgetFixture || step.replyFixture || step.memberFixture || step.closeWaitFixture || step.reportFixture;

/** The groups to walk, in order: [steps, the fixture's environment]. No part: all of them. */
export function walkGroups(steps, part) {
  const main = steps.filter(step => !own(step));
  const others = [
    [steps.filter(step => step.sidechatFixture)],
    [steps.filter(step => step.budgetFixture)], [steps.filter(step => step.replyFixture), { WALK_REPLY_FIXTURE: "1" }],
    [steps.filter(step => step.memberFixture)], [steps.filter(step => step.closeWaitFixture), { WALK_CLOSE_WAIT_FIXTURE: "1" }],
    [steps.filter(step => step.reportFixture), { WALK_REPORT_FIXTURE: "1" }],
  ];
  if (!part) return [[main], ...others];
  if (part.total !== PARTS) throw new Error(`the walk has ${PARTS} parts, not ${part.total}`);
  const starts = main.filter(step => step.partStart);
  if (starts.length !== 1) throw new Error(`one step of the main conversation starts part 2 (partStart), not ${starts.length}`);
  const at = main.indexOf(starts[0]);
  return part.index === 1 ? [[main.slice(0, at)], ...others] : [[main.slice(at)]];
}

/**
 * Judges what the parts walked against every step of the walk.
 * @param {string[]} names every step's name
 * @param {{part: {index: number, total: number}, walked: {lang: string, step: string, outcome: "ok" | "failed" | "skipped"}[], failed: number}[]} parts
 * @returns {{ok: boolean, problems: string[], walked: number}}
 */
export function aggregateParts(names, parts, langs = LANGS) {
  const problems = [];
  if (!names.length) problems.push("the walk has no steps");
  if (new Set(names).size !== names.length) problems.push("two steps have the same name, so one cannot be told from the other");
  for (let index = 1; index <= PARTS; index++) {
    const reported = parts.filter(one => one.part.index === index && one.part.total === PARTS).length;
    if (reported !== 1) problems.push(`part ${index}/${PARTS} reported ${reported} times`);
  }
  const key = (lang, step) => `${lang} ${step}`, expected = new Set(langs.flatMap(lang => names.map(step => key(lang, step)))), by = new Map();
  for (const { part, walked, failed } of parts) {
    if (failed > 0) problems.push(`part ${part.index}/${part.total} had ${failed} failure(s)`);
    for (const { lang, step, outcome } of walked) {
      if (outcome !== "ok") problems.push(`${outcome ?? "no outcome"}, not ok: ${key(lang, step)}`);
      by.set(key(lang, step), [...(by.get(key(lang, step)) ?? []), part.index]);
    }
  }
  for (const one of expected) if (!by.has(one)) problems.push(`walked in no part: ${one}`);
  for (const [one, where] of by) {
    if (where.length > 1) problems.push(`walked more than once (parts ${where.join(", ")}): ${one}`);
    if (!expected.has(one)) problems.push(`not a step of this walk: ${one}`);
  }
  return { ok: problems.length === 0, problems, walked: by.size };
}
