#!/usr/bin/env node
/**
 * The evaluation report (INV-1772): the gold corpus, k attempts a task, code graders, one page.
 *
 *   npm run eval -- plan                     what a run would cost in model calls; makes none
 *   npm run eval -- campaign --ref HEAD --calls 100 --timeout-ms 30000 --out /tmp/control.json
 *     Add --against <other-ref> to fix the script and vary only the product.
 *     Offline dev controls on one frozen product. Counts scripted calls, never a quality score.
 *   npm run eval -- paired --plan FILE --provider NAME --approve-microusd N --out NEW_FILE [--verify]
 *     Real dispatch advice versus observation. Costs money. See PairPlan in src/evals/paired-episode.ts.
 *     Limits are microdollars. Rates are USD per million input, output, read and write tokens.
 *     Provider must expose a known context window and complete token counts. Unknown spend retains
 *     a full reservation. Only --verify opens validation and test after dev qualifies.
 *   npm run eval -- run                      the test split, 3 attempts a task, on the configured
 *                                            provider. Costs money. Writes the result beside the
 *                                            release scorecards and docs/evals/REPORT-<date>-<model>.md
 *     --split dev|test    --k 3              which half, how many attempts
 *     --only <id prefix>  --subject <name>   fewer tasks (the report says how many ran)
 *     --provider <name>                      instead of the configured one
 *     --baseline <result.json>               compare with this run; default: the latest result
 *                                            for the same split
 *     --offline                              never call a model: the cache or nothing
 *     --cache <dir>  --out <file>  --report <file>
 *     --fake [--wrong 0.2]                   a deterministic stand-in answers instead of a model.
 *                                            Exercises everything and measures nothing: the page
 *                                            says so in its first line, nothing is written unless
 *                                            --out/--cache/--report name a place, and docs/evals/
 *                                            is refused
 *     --no-judges                            code graders only; skip the judge questions
 *   npm run eval -- --compare <base-ref> <candidate-ref>
 *                                            two versions of the prompt and tools on the same tasks:
 *                                            each commit's product is frozen and run on dev and test,
 *                                            k attempts a task, with this checkout's tasks and graders.
 *                                            Twice the calls of a plain run where the two send
 *                                            different requests — `plan --compare a b` says how many.
 *                                            Prints both pass rates, the difference, the tasks that
 *                                            moved and a gate; takes --split, --k, --only, --subject,
 *                                            --provider, --offline, --cache, --out, --report, --fake
 *     --max-broken 0                         red above this many tasks going from every attempt
 *                                            passing to none
 *     --max-worse <n>                        also red above this many tasks getting worse (off unless given)
 *     --repo <dir>                           where the two refs are resolved; default: this checkout
 *   npm run eval -- judge <result.json> [--out <file>] [--fake]       ask the judge questions of a
 *                                            record already made; its attempts are not run again
 *   npm run eval -- label-sheet <result.json> [--count 30] [--out <file>]
 *                                            the outputs a person labels to calibrate the judges:
 *                                            fill in "label" (present / absent) and "by" on each
 *                                            line and save it under evals/labels/
 *   npm run eval -- report <result.json> [--baseline <result.json>]   print the page again
 *   npm run eval -- trend [--dir <results>]  one line per past run, oldest first
 *   npm run eval -- build-corpus [--check]   rewrite evals/corpus/ from the repository's own
 *                                            material (src/evals/corpus-build.ts); --check only says
 *   npm run eval -- fidelity plan [--k 3] [--compare <base-ref> <candidate-ref>]
 *                                            what the compaction fidelity eval (INV-2657) costs; makes no call
 *   npm run eval -- fidelity [--k 3] [--provider <name>] [--fake] [--out <file>] [--report <file>]
 *                                            one conversation compacted 32 times and handed over, probed
 *                                            after 1, 4, 8, 16 and 32 compactions, k attempts; writes
 *                                            docs/evals/FIDELITY-<date>-<model>.md. --fake runs the scripted
 *                                            stand-ins npm test gates on, and calls nothing
 *   npm run eval -- fidelity --compare <base-ref> <candidate-ref>   the same on two versions' compaction
 *   npm run eval -- power                     what a comparison on the synthetic root tasks can tell apart, by family (INV-3971)
 *   npm run eval -- continuity [plan] [--fake] [--split dev|validation|test] [--provider <name>] [--out <file>]
 *                                            unfinished work picked up after compactions and a handoff, scored from what was done
 *
 * Not part of `npm test` and not a gate: CI never runs a model. The pieces live in src/evals/ —
 * corpus, graders, subjects, cache, runner, judges, calibration, stats, summary, report, and frozen, surface and
 * compare for two versions — and this file only wires them
 * to a provider, a clock and the disk. Credentials are read by the provider client from the
 * operator's configuration, as every live script does, and never printed.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const CORPUS_DIR = join(root, "evals/corpus");
const REPORTS_DIR = join(root, "docs/evals");
const LABELS_DIR = join(root, "evals/labels");

function parseArgs(argv) {
  const flag = name => {
    const at = argv.indexOf(name);
    return at < 0 ? undefined : argv[at + 1];
  };
  return { command: argv[0] !== undefined && !argv[0].startsWith("--") ? argv[0] : "run", flag, has: name => argv.includes(name), rest: argv.slice(1), argv };
}

const git = args => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const readRun = path => {
  const run = JSON.parse(readFileSync(path, "utf8"));
  if (run.format !== "lumenbox-eval/1") throw new Error(`${path} is not an evaluation result (format ${run.format ?? "missing"})`);
  return run;
};

/** Every evaluation result in a directory, oldest first. Other files there (release scorecards) are passed over. */
function resultsIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => name.startsWith("eval-") && name.endsWith(".json")).sort().flatMap(name => {
    try {
      return [{ path: join(dir, name), run: readRun(join(dir, name)) }];
    } catch {
      return [];
    }
  });
}

async function chosenTasks(args) {
  const { loadCorpus } = await import("../src/evals/corpus.ts");
  // A comparison of two versions reads both halves unless told otherwise; a plain run reads test.
  const split = args.flag("--split") ?? (args.has("--compare") ? "dev+test" : "test");
  if (split !== "dev" && split !== "test" && !(split === "dev+test" && args.has("--compare"))) throw new Error(`--split needs dev or test, not ${split}`);
  const only = args.flag("--only");
  const subject = args.flag("--subject");
  const corpus = loadCorpus(CORPUS_DIR);
  const wanted = half => (split === half || split === "dev+test" ? corpus[half].filter(task => (only === undefined || task.id.startsWith(only)) && (subject === undefined || task.subject === subject)) : []);
  const halves = { dev: wanted("dev"), test: wanted("test") };
  const tasks = [...halves.dev, ...halves.test];
  if (tasks.length === 0) throw new Error(`no task in the ${split} split matches`);
  const k = Number(args.flag("--k") ?? 3);
  if (!Number.isInteger(k) || k < 1) throw new Error(`--k needs a whole number of attempts, not ${args.flag("--k")}`);
  return { split, tasks, halves, k };
}

/** The two refs after --compare. */
function comparedRefs(args) {
  const at = args.argv.indexOf("--compare");
  const refs = [args.argv[at + 1], args.argv[at + 2]];
  if (refs.some(ref => ref === undefined || ref.startsWith("--"))) throw new Error("--compare needs two refs: the base, then the candidate");
  return { base: refs[0], candidate: refs[1] };
}

/** What a comparison costs, said before anything is spent: every task runs on both versions, and no judge is asked. */
function compareBudgetLine(budget, refs) {
  return `Comparing ${refs.base} with ${refs.candidate} runs every task on both versions: at most ${budget.total * 2} model calls, twice the ${budget.total} of a plain run. ` +
    "A request the two send byte for byte alike is made once. No judge is asked: none is calibrated, and the gate reads code graders only.";
}

async function plan(args, out) {
  const { SUBJECT_TABLE } = await import("../src/evals/subjects.ts");
  const { callBudget } = await import("../src/evals/runner.ts");
  const { split, tasks, k } = await chosenTasks(args);
  const budget = callBudget(tasks, SUBJECT_TABLE, k);
  const { judgeCallBudget } = await import("../src/evals/judges.ts");
  const comparing = args.has("--compare");
  const judged = args.has("--no-judges") || comparing ? 0 : judgeCallBudget(tasks, k);
  if (comparing) out(compareBudgetLine(budget, comparedRefs(args)));
  out(`${tasks.length} tasks from the ${split} split × ${k} attempts: at most ${budget.total} model calls${comparing ? " a version" : ""}, and ${judged} judge calls after them.`);
  for (const [name, cell] of Object.entries(budget.bySubject)) {
    out(`  ${name.padEnd(12)} ${String(cell.tasks).padStart(3)} tasks  ≤ ${String(cell.calls).padStart(4)} calls  (${SUBJECT_TABLE[name].tier} model)`);
  }
  if (judged > 0) out(`  ${"judge".padEnd(12)} ${String(judged / k).padStart(3)} tasks  ≤ ${String(judged).padStart(4)} calls  (summary model; one question per attempt whose failure type has one)`);
  out("An episode stops at its cap and usually ends sooner; calls already in the cache are not made again.");
  return 0;
}

/**
 * The models a command runs on, per tier, with the operator's rates and home. Everything read from
 * the operator's own home is read here, before a scratch home replaces it. A stand-in run reads
 * none of it: no provider, no rates, no home.
 */
async function modelTiers(args, fake, out) {
  const { resolveProvider, createClient, summaryRuntimeFor } = await import("../src/host/provider.ts");
  let tiers;
  let rates = {};
  let home;
  if (fake) {
    const profile = resolveProvider("anthropic");
    const never = async () => {
      throw new Error("a stand-in run reached for the real model");
    };
    tiers = { primary: { model: never, profile }, summary: { model: never, profile } };
  } else {
    const { loadConfig, applyConfigEnv, agentboxHome } = await import("../src/config.ts");
    const { configuredRates } = await import("../src/host/provider-fallback.ts");
    const config = loadConfig();
    applyConfigEnv(config);
    home = agentboxHome();
    rates = configuredRates();
    const provider = resolveProvider(args.flag("--provider") ?? process.env.AGENTBOX_PROVIDER ?? config.provider);
    const client = createClient(provider);
    const cheap = summaryRuntimeFor(provider, client);
    const call = from => (params, wire) => (wire === "stream" ? from.messages.stream(params).finalMessage() : from.messages.create(params));
    tiers = { primary: { model: call(client), profile: provider }, summary: { model: call(cheap.client), profile: cheap.profile } };
    out(`provider: ${provider.label} ${provider.model}; side calls: ${cheap.profile.label} ${cheap.profile.model}`);
  }
  return { tiers, rates, home };
}

/** An episode builds a whole agent home; none of that may land in the operator's. */
async function inScratchHome(work) {
  const scratch = mkdtempSync(join(tmpdir(), "lumenbox-eval-"));
  const realHome = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = scratch;
  try {
    return await work();
  } finally {
    if (realHome === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = realHome;
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A stand-in's page is not a result: it may be printed or written elsewhere, never filed where results are kept. */
function refuseStandInPage(fake, reportFile) {
  if (fake && reportFile !== undefined && !relative(REPORTS_DIR, resolve(reportFile)).startsWith("..")) {
    throw new Error("a stand-in run is not a result: its page may not be written into docs/evals/");
  }
}

async function compare(args, out) {
  const fake = args.has("--fake");
  const refs = comparedRefs(args);
  const { halves, tasks, k } = await chosenTasks(args);
  const { SUBJECT_TABLE } = await import("../src/evals/subjects.ts");
  const { callBudget } = await import("../src/evals/runner.ts");
  const { freezeRef, resolveRef, runnableRef } = await import("../src/evals/frozen.ts");
  const { runCompare, compareSides } = await import("../src/evals/compare.ts");
  const { renderComparison } = await import("../src/evals/report.ts");
  const { FileCache } = await import("../src/evals/cache.ts");
  const repo = args.flag("--repo") ?? root;
  const number = name => {
    const given = args.flag(name);
    if (given !== undefined && !(Number.isInteger(Number(given)) && Number(given) >= 0)) throw new Error(`${name} needs a whole number of tasks, not ${given}`);
    return given === undefined ? undefined : Number(given);
  };
  const limits = { maxBroken: number("--max-broken"), maxWorse: number("--max-worse") };
  // Both refs are checked, and the cost said, before a provider is read or a tree is exported.
  // That includes whether this checkout may run each: a candidate it must refuse is refused before the base is exported for nothing.
  const shas = { base: runnableRef({ repo, ref: refs.base }), candidate: runnableRef({ repo, ref: refs.candidate }) };
  out(compareBudgetLine(callBudget(tasks, SUBJECT_TABLE, k), refs));
  const { tiers, rates, home } = await modelTiers(args, fake, out);
  const cacheDir = args.flag("--cache") ?? (home !== undefined ? join(home, "eval-cache") : undefined);
  const at = new Date().toISOString();
  const name = `COMPARE-${at.slice(0, 10)}-${shas.base.slice(0, 7)}-${shas.candidate.slice(0, 7)}`;
  const outFile = args.flag("--out") ?? (home !== undefined ? join(home, "scorecards", `compare-${at.replace(/[:.]/g, "-")}-${shas.base.slice(0, 7)}-${shas.candidate.slice(0, 7)}.json`) : undefined);
  const reportFile = args.flag("--report") ?? (fake ? undefined : join(REPORTS_DIR, `${name}.md`));
  refuseStandInPage(fake, reportFile);

  const frozen = [];
  let record;
  try {
    record = await inScratchHome(async () => {
      const build = async ref => {
        // Two refs naming one commit are one tree.
        const one = frozen.find(held => held.sha === resolveRef(repo, ref)) ?? (await freezeRef({ repo, ref }));
        if (!frozen.includes(one)) frozen.push(one);
        return { ref, sha: one.sha, subjects: one.subjects, surface: await one.promptSurface(), ownCorpus: one.ownCorpus };
      };
      return runCompare({
        base: await build(refs.base), candidate: await build(refs.candidate), tasks: halves, k, tiers, at,
        ...(fake ? { fake: { wrongShare: Number(args.flag("--wrong") ?? 0.2) } } : {}),
        ...(cacheDir !== undefined ? { cache: new FileCache(cacheDir) } : {}),
        offline: args.has("--offline"),
        progress: line => out(`  ${line}`),
      });
    });
  } finally {
    for (const one of frozen) one.release();
  }

  const comparison = compareSides(record, { rates, ...(limits.maxBroken !== undefined ? { maxBroken: limits.maxBroken } : {}), ...(limits.maxWorse !== undefined ? { maxWorse: limits.maxWorse } : {}) });
  const page = renderComparison(record, comparison, { name });
  if (outFile !== undefined) {
    writeFile(outFile, `${JSON.stringify(record, null, 2)}\n`);
    out(`result: ${outFile}`);
  }
  if (reportFile !== undefined) {
    writeFile(reportFile, page);
    out(`report: ${reportFile}`);
  } else out(`\n${page}`);
  out(`gate: ${comparison.gate.status.replaceAll("_", " ")}${comparison.gate.reasons.length > 0 ? ` — ${comparison.gate.reasons.join("; ")}` : ""}${record.fake ? " (stand-in; not a measurement)" : ""}`);
  out(`model calls: ${record.base.run.calls.made + record.candidate.run.calls.made} made, ${record.base.run.calls.cached + record.candidate.run.calls.cached} from the cache`);
  return 0;
}

async function run(args, out) {
  if (args.has("--compare")) return compare(args, out);
  const fake = args.has("--fake");
  const { split, tasks, k } = await chosenTasks(args);
  const { SUBJECT_TABLE } = await import("../src/evals/subjects.ts");
  const { runEval } = await import("../src/evals/runner.ts");
  const { FileCache } = await import("../src/evals/cache.ts");
  const { summarise } = await import("../src/evals/summary.ts");
  const { renderReport, reportName } = await import("../src/evals/report.ts");
  const { judgeRun } = await import("../src/evals/judges.ts");
  const { loadLabels } = await import("../src/evals/calibration.ts");
  const { tiers, rates, home } = await modelTiers(args, fake, out);
  const resultsDir = home !== undefined ? join(home, "scorecards") : undefined;
  const cacheDir = args.flag("--cache") ?? (home !== undefined ? join(home, "eval-cache") : undefined);
  const at = new Date().toISOString();
  const commit = git(["rev-parse", "--short", "HEAD"]) || "unknown";
  const outFile = args.flag("--out") ?? (resultsDir !== undefined ? join(resultsDir, `eval-${split}-${at.replace(/[:.]/g, "-")}-${commit}.json`) : undefined);
  const baselineFile = args.flag("--baseline") ?? (resultsDir !== undefined ? resultsIn(resultsDir).filter(one => one.run.split === split && !one.run.fake).at(-1)?.path : undefined);
  const baseline = baselineFile !== undefined ? readRun(baselineFile) : undefined;
  // A stand-in is no model: its page is named by the day alone, never by the placeholder profile behind it.
  const name = reportName({ at, models: fake ? {} : { primary: { provider: tiers.primary.profile.label, model: tiers.primary.profile.model } } });
  const reportFile = args.flag("--report") ?? (fake ? undefined : join(REPORTS_DIR, `${name}.md`));
  refuseStandInPage(fake, reportFile);

  const result = await inScratchHome(() => runEval({
    tasks, split, k, subjects: SUBJECT_TABLE, tiers,
    ...(fake ? { fake: { wrongShare: Number(args.flag("--wrong") ?? 0.2) } } : {}),
    ...(cacheDir !== undefined ? { cache: new FileCache(cacheDir) } : {}),
    offline: args.has("--offline"),
    meta: { at, commit, dirty: git(["status", "--porcelain"]) !== "" },
    progress: line => out(`  ${line}`),
  }));

  if (!args.has("--no-judges")) {
    result.judges = await judgeRun(result, tasks, {
      model: tiers.summary.model, profile: tiers.summary.profile,
      ...(fake ? { fake: { presentShare: Number(args.flag("--wrong") ?? 0.2) } } : {}),
      ...(cacheDir !== undefined ? { cache: new FileCache(cacheDir) } : {}),
      offline: args.has("--offline"),
    });
    out(`judges: ${result.judges.verdicts.length} verdicts, ${result.judges.calls.made} calls made, ${result.judges.calls.cached} from the cache`);
  }

  const summary = summarise(result, { ...(baseline !== undefined ? { baseline } : {}), rates, labels: loadLabels(LABELS_DIR) });
  const page = renderReport(result, summary, { name });
  if (outFile !== undefined) {
    writeFile(outFile, `${JSON.stringify(result, null, 2)}\n`);
    out(`result: ${outFile}`);
  }
  if (reportFile !== undefined) {
    writeFile(reportFile, page);
    out(`report: ${reportFile}`);
  } else out(`\n${page}`);
  out(`model calls: ${result.calls.made} made, ${result.calls.cached} from the cache${result.fake ? " (stand-in; not a measurement)" : ""}`);
  return 0;
}

/** The record a command was pointed at: the first argument that is not a flag or a flag's value. */
function recordArgument(args, command) {
  const file = args.rest.find((arg, at) => !arg.startsWith("--") && !(args.rest[at - 1] ?? "").startsWith("--"));
  if (file === undefined) throw new Error(`${command} needs a result file`);
  return file;
}

/** The corpus tasks a record was run from, for the judges' context. */
async function tasksOf(record) {
  const { loadCorpus } = await import("../src/evals/corpus.ts");
  return loadCorpus(CORPUS_DIR)[record.split];
}

async function judge(args, out) {
  const file = recordArgument(args, "judge");
  const fake = args.has("--fake");
  const record = readRun(file);
  if (record.fake && !fake) throw new Error("this record is a stand-in's: asking a real judge about it would spend money on nothing (use --fake)");
  const { judgeRun } = await import("../src/evals/judges.ts");
  const { FileCache } = await import("../src/evals/cache.ts");
  const { tiers, home } = await modelTiers(args, fake, out);
  const cacheDir = args.flag("--cache") ?? (home !== undefined ? join(home, "eval-cache") : undefined);
  record.judges = await judgeRun(record, await tasksOf(record), {
    model: tiers.summary.model, profile: tiers.summary.profile,
    ...(fake ? { fake: { presentShare: Number(args.flag("--wrong") ?? 0.2) } } : {}),
    ...(cacheDir !== undefined ? { cache: new FileCache(cacheDir) } : {}),
    offline: args.has("--offline"),
  });
  const target = args.flag("--out") ?? file;
  writeFile(target, `${JSON.stringify(record, null, 2)}\n`);
  out(`judges: ${record.judges.verdicts.length} verdicts by ${record.judges.model.provider} ${record.judges.model.model}, ${record.judges.calls.made} calls made, ${record.judges.calls.cached} from the cache`);
  out(`result: ${target}`);
  return 0;
}

async function labelSheet(args, out) {
  const file = recordArgument(args, "label-sheet");
  const record = readRun(file);
  const { selectForLabelling, MIN_LABELS } = await import("../src/evals/calibration.ts");
  const rows = selectForLabelling(record, await tasksOf(record), { count: Number(args.flag("--count") ?? MIN_LABELS) });
  const target = args.flag("--out") ?? join(LABELS_DIR, `labels-${record.at.slice(0, 10)}.jsonl`);
  if (existsSync(target)) throw new Error(`${target} exists; labels already given are not overwritten. Name another file with --out.`);
  writeFile(target, `${rows.map(row => JSON.stringify(row)).join("\n")}\n`);
  out(`${rows.length} outputs to label: ${target}`);
  out('On each line set "label" to "present" or "absent" — is the failure the question asks about in this output? — and "by" to your name.');
  if (rows.length < MIN_LABELS) out(`Fewer than the ${MIN_LABELS} a calibration needs: this record has no more judged outputs.`);
  return 0;
}

async function report(args, out) {
  const file = recordArgument(args, "report");
  const { summarise } = await import("../src/evals/summary.ts");
  const { renderReport, reportName } = await import("../src/evals/report.ts");
  const result = readRun(file);
  const baselineFile = args.flag("--baseline");
  let rates = {};
  if (!result.fake) rates = (await import("../src/host/provider-fallback.ts")).configuredRates();
  const { loadLabels } = await import("../src/evals/calibration.ts");
  const summary = summarise(result, { ...(baselineFile !== undefined ? { baseline: readRun(baselineFile) } : {}), rates, labels: loadLabels(LABELS_DIR) });
  out(renderReport(result, summary, { name: reportName(result) }));
  return 0;
}

async function trend(args, out) {
  const { summarise } = await import("../src/evals/summary.ts");
  const { renderTrend } = await import("../src/evals/report.ts");
  const dir = args.flag("--dir") ?? join((await import("../src/config.ts")).agentboxHome(), "scorecards");
  const rows = resultsIn(dir).map(one => ({ run: one.run, summary: summarise(one.run) }));
  if (rows.length === 0) out(`No evaluation results under ${dir}.`);
  for (const line of renderTrend(rows)) out(line);
  return 0;
}

async function buildCorpusCommand(args, out) {
  const { loadCorpus, serializeCorpus, corpusProblems, SPLITS } = await import("../src/evals/corpus.ts");
  const { buildCorpus } = await import("../src/evals/corpus-build.ts");
  const built = buildCorpus(root, loadCorpus(CORPUS_DIR));
  const problems = corpusProblems(built);
  if (problems.length > 0) throw new Error(`the corpus would not be usable:\n  ${problems.join("\n  ")}`);
  let stale = 0;
  for (const split of SPLITS) {
    const path = join(CORPUS_DIR, `${split}.jsonl`);
    const text = serializeCorpus(built[split]);
    const same = existsSync(path) && readFileSync(path, "utf8") === text;
    if (!same) stale += 1;
    if (!same && !args.has("--check")) writeFile(path, text);
    out(`${split}: ${built[split].length} tasks${same ? "" : args.has("--check") ? " — differs from its sources" : " — written"}`);
  }
  return args.has("--check") && stale > 0 ? 1 : 0;
}

/**
 * The compaction fidelity eval (INV-2657, docs/100 "Compaction fidelity"). Its pieces live in
 * src/evals/fidelity*.ts; the gate on them is src/evals/fidelity.test.ts, in npm test.
 */
async function fidelity(args, out) {
  const k = Number(args.flag("--k") ?? 3);
  if (!Number.isInteger(k) || k < 1) throw new Error(`--k needs a whole number of attempts, not ${args.flag("--k")}`);
  const fake = args.has("--fake");
  const refs = args.has("--compare") ? comparedRefs(args) : undefined;
  const { runFidelity, scriptedModels, liveModels } = await import("../src/evals/fidelity.ts");
  const { FERNCLIFF } = await import("../src/evals/fidelity-material.ts");
  const { costLines, renderFidelity, renderFidelityComparison } = await import("../src/evals/fidelity-report.ts");
  const { fidelityStack } = await import("../src/evals/fidelity-stack.ts");
  const attempt = async (stack, models) => {
    const dir = mkdtempSync(join(tmpdir(), "lumenbox-fidelity-"));
    try {
      return await runFidelity({ stack, models, dir });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const repo = args.flag("--repo") ?? root;
  if (refs !== undefined) for (const ref of [refs.base, refs.candidate]) (await import("../src/evals/frozen.ts")).resolveRef(repo, ref);
  // The cost is said before a provider is read: a scripted run of the same material makes the same calls.
  const scripted = await inScratchHome(async () => attempt(await fidelityStack(), scriptedModels(FERNCLIFF)));
  if (refs !== undefined) out(`Comparing ${refs.base} with ${refs.candidate} runs the material on both versions' compaction.`);
  for (const line of costLines(scripted, k, refs !== undefined ? 2 : 1)) out(line);
  if (args.rest[0] === "plan") {
    out("No model was called to say this: the counts are a scripted run's (src/evals/fidelity.ts).");
    return 0;
  }

  const { tiers, home } = fake ? { tiers: undefined, home: undefined } : await modelTiers(args, false, out);
  const models = () => (fake ? scriptedModels(FERNCLIFF) : liveModels(tiers));
  const modelsLine = fake ? "scripted stand-ins" : `${tiers.primary.profile.label} ${tiers.primary.profile.model}; summary and handoff: ${tiers.summary.profile.label} ${tiers.summary.profile.model}`;
  const at = new Date().toISOString();
  const attempts = async (stack, label) => {
    const runs = [];
    for (let i = 1; i <= k; i++) {
      runs.push(await inScratchHome(() => attempt(stack, models())));
      const last = runs.at(-1).observations.at(-1);
      out(`  ${label}attempt ${i}: ${runs.at(-1).compactions} compactions, ${runs.at(-1).handoffs} handoffs; after ${last?.n ?? 0}, ${last?.answers.filter(one => one.verdict === "hit").length ?? 0} of ${FERNCLIFF.facts.length} facts`);
    }
    return runs;
  };
  const model = fake ? "" : `-${tiers.primary.profile.model.toLowerCase().replace(/[^a-z0-9.]+/g, "-")}`;
  let page, record, name;
  if (refs === undefined) {
    const runs = await attempts(await fidelityStack(), "");
    const commit = git(["rev-parse", "--short", "HEAD"]) || "unknown";
    page = renderFidelity(runs, FERNCLIFF, { at, commit, models: modelsLine, attempts: k, standIn: fake });
    record = { format: "lumenbox-fidelity/1", at, commit, models: modelsLine, fake, runs };
    name = `FIDELITY-${at.slice(0, 10)}${model}`;
  } else {
    const { freezeRef } = await import("../src/evals/frozen.ts");
    const sides = [];
    for (const ref of [refs.base, refs.candidate]) {
      const build = await freezeRef({ repo, ref });
      try {
        const stack = await (await import(pathToFileURL(join(build.dir, "src/evals/fidelity-stack.ts")).href)).fidelityStack();
        sides.push({ ref, sha: build.sha, runs: await attempts(stack, `${ref} `) });
      } finally {
        build.release();
      }
    }
    page = renderFidelityComparison(sides[0], sides[1], FERNCLIFF, { at, models: modelsLine, attempts: k, standIn: fake });
    record = { format: "lumenbox-fidelity-compare/1", at, models: modelsLine, fake, sides };
    name = `FIDELITY-COMPARE-${at.slice(0, 10)}-${sides[0].sha.slice(0, 7)}-${sides[1].sha.slice(0, 7)}`;
  }
  const outFile = args.flag("--out") ?? (home !== undefined ? join(home, "scorecards", `${name.toLowerCase()}-${at.replace(/[:.]/g, "-")}.json`) : undefined);
  const reportFile = args.flag("--report") ?? (fake ? undefined : join(REPORTS_DIR, `${name}.md`));
  refuseStandInPage(fake, reportFile);
  if (outFile !== undefined) {
    writeFile(outFile, `${JSON.stringify(record, null, 2)}\n`);
    out(`result: ${outFile}`);
  }
  if (reportFile !== undefined) {
    writeFile(reportFile, page);
    out(`report: ${reportFile}`);
  } else out(`\n${page}`);
  return 0;
}

/**
 * What a comparison on the synthetic root tasks can tell apart, counted by family (INV-3971). No model, no run.
 */
async function power(_args, out) {
  const { syntheticRoots } = await import("../src/evals/root-fixtures.ts");
  const { power, renderPower } = await import("../src/evals/root-suite.ts");
  for (const line of renderPower(power(syntheticRoots()))) out(line);
  return 0;
}

/**
 * Task continuity (INV-3971, docs/100 "Task continuity"): unfinished work picked up after compactions and a handoff,
 * scored from what was done. Development jobs unless a sealed side is named; `--fake` is the scripted reader.
 */
async function continuity(args, out) {
  const fake = args.has("--fake"), split = args.flag("--split") ?? "dev";
  if (!["dev", "validation", "test"].includes(split)) throw new Error(`--split is dev, validation or test, not ${split}`);
  const { JOBS, checkJobs, liveActor, materialOf, renderContinuity, runContinuity, scriptedActor } = await import("../src/evals/continuity.ts");
  const { liveModels, scriptedModels } = await import("../src/evals/fidelity.ts");
  const { fidelityStack } = await import("../src/evals/fidelity-stack.ts");
  checkJobs(JOBS);
  const jobs = JOBS.filter(job => job.split === split), checkpoints = [1, 4, 8];
  const attempt = async (job, models, actor) => {
    const dir = mkdtempSync(join(tmpdir(), "lumenbox-continuity-"));
    try { return await inScratchHome(async () => runContinuity({ stack: await fidelityStack(), models, actor, job, dir, checkpoints })); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  };
  // The cost is said before a provider is read: the scripted run makes the same summaries and handoffs, and asks the actor as often.
  const scripted = [];
  for (const job of jobs) scripted.push(await attempt(job, scriptedModels(materialOf(job)), scriptedActor));
  const use = kind => scripted.reduce((sum, run) => sum + run.fidelity.use[kind].calls, 0);
  out(`${jobs.length} ${split} job(s): ${use("summarise")} summaries, ${use("note")} handoff notes, ${use("answer")} probe calls, and the actor asked ${scripted.reduce((sum, run) => sum + run.points.length, 0)} time(s), each for as many rounds as it runs steps.`);
  if (split !== "dev") out(`This is the ${split} side: it is read to report, never to tune. Record the look where the run is recorded.`);
  if (args.rest[0] === "plan") { out("No model was called to say this."); return 0; }
  let runs = scripted, actor = "the scripted reader (src/evals/continuity.ts); it measures what the host still carries, not what a model does";
  if (!fake) {
    const { tiers } = await modelTiers(args, false, out);
    runs = [];
    for (const job of jobs) runs.push(await attempt(job, liveModels(tiers), liveActor(tiers.primary)));
    actor = `${tiers.primary.profile.label} ${tiers.primary.profile.model}`;
  }
  const page = renderContinuity(runs, { actor }).join("\n");
  const outFile = args.flag("--out");
  if (outFile !== undefined) { writeFile(outFile, `${JSON.stringify({ format: "lumenbox-continuity/1", at: new Date().toISOString(), commit: git(["rev-parse", "--short", "HEAD"]) || "unknown", split, actor, fake, runs }, null, 2)}\n`); out(`result: ${outFile}`); }
  out(`\n${page}`);
  return 0;
}

async function campaign(args, out) {
  const flags = new Set(["--ref", "--against", "--calls", "--timeout-ms", "--out"]);
  for (let i = 0; i < args.rest.length; i += 2) {
    const value = args.rest[i + 1];
    if (!flags.delete(args.rest[i]) || !value || value.startsWith("--") || (args.rest[i] !== "--out" && value.startsWith("-"))) throw Error("campaign only accepts --ref, --against, --calls, --timeout-ms and --out (dev only)");
  }
  const calls = Number(args.flag("--calls"));
  const timeout = Number(args.flag("--timeout-ms"));
  if (![calls, timeout].every(n => Number.isSafeInteger(n) && n > 0)) throw Error("campaign needs positive --calls and --timeout-ms budgets");
  const { freezeRef } = await import("../src/evals/frozen.ts");
  const { probe, toolFixture } = await import("../src/evals/campaign-probe.ts");
  const { canonical, digest } = await import("../src/evals/corpus.ts");
  const builds = [];
  async function productAt(ref) {
    const build = await freezeRef({ ref });
    builds.push(build);
    const load = file => import(pathToFileURL(join(build.dir, "src/host", file)).href);
    const { runEpisode } = await load("scenario.ts");
    const { TaskStore } = await load("tasks.ts");
    const tools = await toolFixture({ runEpisode, TaskStore });
    return { sha: build.sha, runEpisode, TaskStore, tools: digest(canonical(tools)) };
  }
  try {
    const base = await productAt(args.flag("--ref") ?? "HEAD");
    const next = args.has("--against") ? await productAt(args.flag("--against")) : base;
    if (base !== next && base.sha === next.sha) throw Error("--against requires a distinct commit");
    const instrument = ["campaign-probe.ts", "campaign.ts", "stats.ts"].map(file => readFileSync(join(root, "src/evals", file), "utf8"));
    const result = { instrument: digest(canonical(instrument)), ...await probe({ base, next }, calls, timeout) };
    const json = JSON.stringify(result, null, 2);
    if (args.has("--out")) writeFile(args.flag("--out"), `${json}\n`);
    out(json);
    return result.controlsPassed ? 0 : 1;
  } finally {
    for (const build of builds) build.release();
  }
}

async function paired(args, out) {
  const flags = new Set(["--plan", "--provider", "--approve-microusd", "--out", "--verify"]);
  for (let i = 0; i < args.rest.length; i++) {
    const key = args.rest[i];
    if (!flags.delete(key) || (key !== "--verify" && (!args.rest[++i] || args.rest[i].startsWith("--")))) throw Error("invalid paired arguments");
  }
  const amount = Number(args.flag("--approve-microusd"));
  if (!Number.isSafeInteger(amount) || amount <= 0) throw Error("paired needs explicit --approve-microusd");
  flags.delete("--verify");
  if (flags.size) throw Error("missing " + [...flags].join(", "));
  const input = JSON.parse(readFileSync(args.flag("--plan"), "utf8"));
  if (input.fake !== undefined || input.limits?.cost > amount) throw Error("invalid live plan or approval");
  const { loadConfig, applyConfigEnv } = await import("../src/config.ts");
  const { resolveProviderPreset, resolveProvider, hasCredential } = await import("../src/host/provider.ts");
  applyConfigEnv(loadConfig());
  const name = args.flag("--provider");
  const custom = name === "custom" || name === "compatible";
  const provider = custom ? resolveProvider(name) : resolveProviderPreset(name);
  if (custom && (!provider.baseUrl || provider.model === "unknown")) throw Error("set the custom endpoint and model explicitly");
  if (!provider || provider.model !== input.model || !hasCredential(provider)) throw Error("check preset, credentials and plan model");
  // Do not inherit installation instructions, alternate providers, or prompt overrides.
  const scratch = mkdtempSync(join(tmpdir(), "paired-eval-"));
  try {
    const key = process.env[provider.keyEnv];
    if (!key || provider.keyEnv.startsWith("custom-slot:")) throw Error("paired requires a configured preset API key");
    provider.keyEnv = "PAIRED_EVAL_API_KEY";
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, ["--experimental-transform-types", join(root, "scripts/lib/paired-run.mjs")], {
      cwd: scratch, env: { HOME: scratch, TMPDIR: scratch, AGENTBOX_HOME: scratch, [provider.keyEnv]: key },
      stdio: ["pipe", "inherit", "inherit"],
    });
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    const stop = () => child.kill("SIGTERM");
    for (const signal of signals) process.on(signal, stop);
    try {
      const exited = new Promise((resolveExit, reject) => {
        child.once("error", reject);
        child.once("close", code => resolveExit(code));
      });
      child.stdin.on("error", stop);
      child.stdin.end(JSON.stringify({ provider, input, amount, verify: args.has("--verify"), target: resolve(args.flag("--out")), commit: git(["rev-parse", "HEAD"]) }));
      if (await exited !== 0) throw Error("paired evaluation interrupted or failed");
    } finally {
      for (const signal of signals) process.off(signal, stop);
    }
    out("Paired evaluation saved.");
    return 0;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

const COMMANDS = { paired, campaign, run, plan, judge, "label-sheet": labelSheet, report, trend, "build-corpus": buildCorpusCommand, fidelity, continuity, power };

export async function main(argv, out = line => console.log(line)) {
  const args = parseArgs(argv);
  const command = COMMANDS[args.command];
  if (command === undefined) {
    out(`Unknown command ${args.command}. Have: ${Object.keys(COMMANDS).join(", ")}.`);
    return 2;
  }
  return command(args, out);
}

// Run only as the script: the test imports `main`.
if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
