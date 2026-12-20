/** Compare one proposed instruction on a frozen set of routing tasks. Only text goes
 * to the model. No skill code runs and neither version can invoke a tool. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { digestOf } from "../host/org-skills.ts";
import { credentialIn } from "../host/secret-scan.ts";

const name = z.string().trim().min(1).max(128);
const groups = z.array(z.object({ to: name, items: z.array(name).min(1) }).strict());
const example = z.object({
  id: name, family: name, split: z.enum(["dev", "holdout"]),
  input: z.string().trim().min(1).max(8000), expected: groups.nullable(),
}).strict();
const bundle = z.object({
  files: z.record(z.string().min(1), z.string()),
  examples: z.array(example).min(2).max(40),
}).strict();
type Example = z.infer<typeof example>;
type Groups = z.infer<typeof groups>;
type Trial = ReturnType<typeof planTrial>;
type Ask = (prompt: string) => Promise<{ text: string; model: string; tokens: number }>;
const protocol = "routing-v2";
export const maxOutputTokens = 2048;
const output = 'Follow the supplied method to route the task. Return only a JSON array of batches [{"to":"destination","items":["id"]}]. Use [] for no batches. Do not perform actions.';
const propose = 'Propose one short instruction to append to the method to correct the failures while preserving successes. ' +
  'Generalize without example identifiers. Return only JSON {"instruction":"..."} or {"instruction":null} if no change is justified.';
const edit = z.object({ instruction: z.string().trim().min(1).max(500).regex(/^[^\r\n]+$/).nullable() }).strict();

function duplicates(batches: Groups): boolean {
  const items = batches.flatMap(b => b.items);
  return items.length !== new Set(items).size;
}

/** Preserve batch boundaries, ignore presentation order. */
function canonical(batches: Groups): string {
  return JSON.stringify(batches.map(b => JSON.stringify([b.to, [...b.items].sort()])).sort());
}

export function planTrial(raw: unknown, provider: string) {
  const parsed = bundle.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid trial input. Check files, examples and batch shapes.");
  const data = parsed.data;
  const skill = data.files["SKILL.md"];
  if (!skill?.trim() || skill.length > 24000) throw new Error("Expected a nonempty SKILL.md up to 24000 characters.");
  if (credentialIn(JSON.stringify(data))) throw new Error("Remove credentials from the trial.");
  const ids = new Set<string>();
  const splits = new Map<string, string>();
  for (const row of data.examples) {
    if (ids.has(row.id) || (row.expected && duplicates(row.expected))) throw new Error("Duplicate task or expected item.");
    ids.add(row.id);
    for (const key of ["family/" + row.family, "input/" + row.input]) {
      if (splits.has(key) && splits.get(key) !== row.split) throw new Error("Keep related tasks in one split.");
      splits.set(key, row.split);
    }
  }
  const dev = data.examples.filter(row => row.split === "dev").length;
  if (!dev || dev === data.examples.length) throw new Error("Both development and holdout tasks are required.");
  const baseline = digestOf(data.files);
  const frozen = JSON.stringify([protocol, maxOutputTokens, provider, baseline, data.examples, output, propose]);
  const digest = createHash("sha256").update(frozen).digest("hex");
  return { data, provider, digest, baseline, maxCalls: dev + 1 + 2 * data.examples.length };
}

type Outcome = { result: string; issues: string[] };
const unknown = new Set(["unlabelled", "unavailable", "model-changed", "timeout"]);

function grade(row: Example, text: string): Outcome {
  if (!row.expected) return { result: "unlabelled", issues: [] };
  let actual: Groups;
  try {
    actual = groups.parse(JSON.parse(text));
  } catch {
    return { result: "invalid-output", issues: ["invalid-output"] };
  }
  const want = new Map(row.expected.flatMap(b => b.items.map(id => [id, b.to] as const)));
  const seen = new Set<string>();
  const issues: string[] = [];
  for (const { to, items } of actual) {
    for (const id of items) {
      if (seen.has(id)) issues.push("duplicate/" + id);
      if (!want.has(id)) issues.push("unexpected/" + JSON.stringify([id, to]));
      else if (want.get(id) !== to) issues.push("wrong-target/" + JSON.stringify([id, to]));
      seen.add(id);
    }
  }
  for (const id of want.keys()) if (!seen.has(id)) issues.push("missing/" + id);
  if (!issues.length && canonical(actual) !== canonical(row.expected)) issues.push("grouping");
  return { result: issues[0]?.split("/")[0] ?? "pass", issues: issues.sort() };
}

function compare(before: Outcome, after: Outcome) {
  if (unknown.has(before.result) || unknown.has(after.result)) return "unknown";
  if (after.issues.some(issue => !before.issues.includes(issue))) return "regressed";
  if (before.result === "pass") return "preserved";
  return after.result === "pass" ? "fixed" : "unresolved";
}

export async function runTrial(plan: Trial, approved: string, ask: Ask) {
  const { data, provider, baseline, digest, maxCalls } = planTrial(plan.data, plan.provider);
  if (digest !== approved) throw new Error("Trial changed. Review a new plan.");
  const skill = data.files["SKILL.md"]!;
  let model = "", tokens = 0, calls = 0;
  const rows: { id: string; split: string; before: string; after: string; change: string }[] = [];
  const observed = new Map<string, Outcome>();
  const gaps = new Set<string>();
  const development: { id: string; result: string }[] = [];
  const report = (verdict: string, instruction?: string, candidate?: string) =>
    ({ protocol, provider, model, digest, baseline, candidate, instruction, verdict, development, rows, calls, tokens, maxCalls,
      tasks: data.examples.length,
      regressions: rows.filter(x => x.change === "regressed").map(x => x.id),
      gaps: [...gaps],
    });
  async function query(prompt: string) {
    calls++;
    try {
      const reply = await ask(prompt);
      tokens += reply.tokens;
      if (!reply.model) return { error: "unavailable" } as const;
      model ||= reply.model;
      if (model !== reply.model) return { error: "model-changed" } as const;
      return { text: reply.text } as const;
    } catch (error) {
      const timedOut = error instanceof Error && ["TimeoutError", "APIConnectionTimeoutError"].includes(error.name);
      return { error: timedOut ? "timeout" : "unavailable" } as const;
    }
  }
  async function attempt(method: string, row: Example) {
    const answer = await query(output + "\n" + JSON.stringify({ method, task: row.input }));
    if (answer.error) return { result: answer.error, issues: [] };
    return grade(row, answer.text);
  }
  const training: { task: string; expected: Groups; result: string }[] = [];
  for (const row of data.examples.filter(x => x.split === "dev")) {
    const outcome = await attempt(skill, row);
    observed.set(row.id, outcome);
    const result = outcome.result;
    if (unknown.has(result)) gaps.add(row.id);
    development.push({ id: row.id, result });
    if (row.expected && !unknown.has(result)) {
      training.push({ task: row.input, result, expected: row.expected });
    }
  }
  if (gaps.size) return report("incomplete");
  if (!training.some(x => x.result !== "pass")) return report("no-failure");
  const suggestion = await query(propose + "\n" + JSON.stringify({ method: skill, training }));
  if (suggestion.error) return { ...report("incomplete"), proposalError: suggestion.error };
  let instruction: string | null;
  try {
    instruction = edit.parse(JSON.parse(suggestion.text)).instruction;
  } catch {
    return report("invalid-proposal");
  }
  if (!instruction) return report("no-edit");
  if (credentialIn(instruction)) return report("invalid-proposal");
  const revised = skill + "\n\n" + instruction + "\n";
  const candidate = digestOf({ ...data.files, "SKILL.md": revised });
  for (const row of data.examples) {
    const reverse = rows.length % 2 === 1;
    const first = await attempt(reverse ? revised : skill, row);
    const second = await attempt(reverse ? skill : revised, row);
    const [before, after] = reverse ? [second, first] : [first, second];
    const initial = observed.get(row.id);
    const unstable = initial && JSON.stringify(initial.issues) !== JSON.stringify(before.issues);
    const change = compare(before, after);
    if (unstable || change === "unknown") gaps.add(row.id);
    rows.push({ id: row.id, split: row.split, before: before.result, after: after.result,
      change: unstable && change !== "regressed" ? "unstable" : change });
  }
  const has = (value: string) => rows.some(x => x.change === value);
  if (has("regressed")) return report("reject", instruction, candidate);
  if (gaps.size) return report("incomplete", instruction, candidate);
  if (has("unresolved") || !has("fixed")) return report("no-gain", instruction, candidate);
  return report("review", instruction, candidate);
}
