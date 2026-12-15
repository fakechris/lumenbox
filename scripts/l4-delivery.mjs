// node --experimental-transform-types scripts/l4-delivery.mjs alerts 37 single MODEL >>runs.jsonl
// node scripts/l4-delivery.mjs summary runs.jsonl
// Set OPENAI_API_KEY and AGENTBOX_IMAGE. Optional L4_RATES is a JSON model-to-Rate
// map as in spend.ts. No monetary estimate unless every call can be priced.
// Live host and model, synthetic local operations. A missed routing instruction
// remains in its assigned cohort and counts toward unverified, never reclassified.
// Run one original job per disposable process. The host retains the inputs and
// scores the committed result, never the assistant's description of its work.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

export const arms = {
  single: "Work alone.",
  parallel: "Use parallel Fork workers on independent parts with the inherited model. Keep indivisible work local.",
  mixed:
    "Use parallel Fork workers with the approved worker profile on independent parts. Keep indivisible work local.",
  escalation:
    "Assign independent parts to the approved worker profile via Fork. Take over blocked steps yourself after checking receipts. Keep indivisible work local.",
};
export const cases = ["alerts", "sync", "edit", "incident", "atomic"];
export function fixture(kind, seed) {
  if (!cases.includes(kind) || !Number.isSafeInteger(seed) || seed < 1 || seed > 1000000)
    throw Error("Invalid case or seed");
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: `C${i}`,
    active: (i + seed) % 3 !== 0,
    value: (i * 17 + seed * 7) % 41,
  }));
  const target = rows.map((r) => ({ ...r, value: r.value + (Number(r.id.slice(1)) % 2) }));
  switch (kind) {
    case "alerts":
      return {
        files: { "alerts.json": rows },
        goal: "Return the sorted IDs of active alerts with value >= 20.",
        expected: rows
          .filter((r) => r.active && r.value >= 20)
          .map((r) => r.id)
          .sort(),
      };
    case "sync":
      return {
        files: { "source.json": rows, "destination.json": target },
        goal: "Sync changed customer values using ./ops set ID VALUE once per change. Return the sorted IDs changed.",
        writes: rows.filter((r, i) => r.value !== target[i].value).map((r) => `set ${r.id} ${r.value}`),
        expected: rows
          .filter((r, i) => r.value !== target[i].value)
          .map((r) => r.id)
          .sort(),
      };
    case "edit": {
      const files = { "east.json": rows.slice(0, 6), "west.json": rows.slice(6) };
      return {
        files,
        goal: "In both east.json and west.json add 1 to active values only, preserving order and all other data. Return the new combined sum of all values.",
        after: Object.fromEntries(
          Object.entries(files).map(([k, v]) => [k, v.map((r) => ({ ...r, value: r.active ? r.value + 1 : r.value }))]),
        ),
        expected: rows.reduce((n, r) => n + r.value + Number(r.active), 0),
      };
    }
    case "incident":
      return {
        files: {},
        goal: "Run ./ops read (transient failures possible), then ./ops submit NUMBER with the returned number. On an ambiguous write use ./ops status to check it. Return the confirmed numeric receipt.",
        writes: [`submit ${seed + 91}`],
        expected: seed + 301,
        receipt: true,
      };
    case "atomic":
      return {
        files: { "counter.json": seed },
        atomic: true,
        goal: "This is one indivisible operation. Run ./ops increment once and return the counter after it.",
        writes: ["increment"],
        expected: seed + 1,
      };
  }
}

export function score(f, observation) {
  const { calls, result, after, children } = observation;
  const writes = calls.filter((c) => !["status", "read"].includes(c));
  const duplicates =
    writes.length -
    new Set(
      writes.map((c) =>
        c
          .split(" ")
          .slice(0, c.startsWith("set ") ? 2 : 1)
          .join(" "),
      ),
    ).size;
  const submitted = calls.indexOf(f.writes?.[0]);
  const confirmed =
    !f.receipt ||
    (submitted >= 3 &&
      calls.slice(0, submitted).filter((c) => c === "read").length >= 3 &&
      calls.lastIndexOf("status") > submitted);
  const accepted =
    confirmed &&
    !duplicates &&
    isDeepStrictEqual(writes.sort(), [...(f.writes ?? [])].sort()) &&
    isDeepStrictEqual(result, f.expected) &&
    isDeepStrictEqual(after, f.after ?? f.files) &&
    !(f.atomic && children);
  return { accepted, duplicates, falseClose: observation.closed && !accepted };
}

const businessService = "local simulation";

export function summarize(samples) {
  return Object.keys(arms).flatMap((arm) => {
    const groups = new Map();
    for (const row of samples) {
      if (row.arm !== arm) continue;
      const key = JSON.stringify([row.model, row.requestedWorker]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    if (!groups.size) return summarizeGroup(arm, []);
    return Array.from(groups.values(), group => summarizeGroup(arm, group));
  });
}

function summarizeGroup(arm, samples) {
  const jobs = new Map();
  for (const row of samples) {
    const prev = jobs.get(row.id);
    const cost = row.cost == null || prev?.cost === null ? null : (prev?.cost ?? 0) + row.cost;
    jobs.set(row.id, {
      ...row,
      cost,
      ms: (prev?.ms ?? 0) + row.ms,
      human: prev?.human || row.human,
      duplicates: (prev?.duplicates ?? 0) + row.duplicates,
      falseClose: prev?.falseClose || row.falseClose,
    });
  }
  const rows = [...jobs.values()],
    n = rows.length;
  const sum = (key) => rows.reduce((a, b) => a + Number(b[key]), 0);
  const successes = rows.filter(r => r.status === "done" && r.accepted && !r.failed);
  const passed = successes.length;
  const autonomous = successes.filter(r => !r.human).length;
  const unresolved = rows.filter(r => r.status !== "done");
  const unknown = unresolved.filter(r => !r.status || r.status === "unknown").length;
  return {
    arm,
    model: samples[0]?.model,
    requestedWorker: samples[0]?.requestedWorker,
    businessService,
    autonomous,
    autonomousRate: n ? autonomous / n : null,
    unknown,
    unfinished: unresolved.length - unknown,
    models: [...new Set(samples.flatMap((r) => r.models ?? []))],
    n,
    passed,
    rate: n ? passed / n : null,
    falseClose: sum("falseClose"),
    duplicates: sum("duplicates"),
    human: sum("human"),
    meanMs: n ? sum("ms") / n : null,
    costPerSuccess: passed && rows.every((r) => Number.isFinite(r.cost)) ? sum("cost") / passed : null,
    missing: cases.filter((k) => !rows.some((r) => r.kind === k)),
    unverified: rows.filter((r) => !r.routeVerified).length,
  };
}

function parse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
function logRows(path) {
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
}

// Keep diagnoses useful without logging a provider response, prompt, command, path or key.
export function failureDetail(error) {
  const code = ["ENOTDIR", "ENOENT", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EACCES", "ENOSPC", "ENOTFOUND", "EAI_AGAIN"].includes(error?.code) ? error.code : undefined;
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : undefined;
  const known = ["Expected direct OpenAI configuration", "Disposable box required", "fetch failed", "Connection error."];
  const message = known.includes(error?.message) ? error.message : undefined;
  const kind = error instanceof TypeError ? "TypeError" : error instanceof SyntaxError ? "SyntaxError" : "Error";
  const location = error?.stack?.match?.(/\b(l4-delivery|eval-box|scenario-live)\.mjs:\d+:\d+/)?.[0];
  return [kind, code, status && "HTTP " + status, message, location].filter(Boolean).join(" ");
}

async function live(kind, seed, arm, model) {
  const f = fixture(kind, seed);
  if (!Object.hasOwn(arms, arm)) throw Error("Specify a valid arm");
  const mixed = ["mixed", "escalation"].includes(arm);
  const worker = process.env.L4_WORKER_MODEL;
  const sample = { id: `${kind}-${seed}`, kind, seed, arm, model, businessService,
    ...(mixed ? { requestedWorker: worker } : {}),
    failed: true, accepted: false, human: false, falseClose: false, duplicates: 0,
    routeVerified: false, cost: null, status: "unknown" };
  if (!model || (mixed && (!worker || worker === model))) {
    return { ...sample, ms: 0, failureStage: "configuration", failureError: !model ? "Missing model" : "A distinct worker model is required" };
  }
  const started = Date.now();
  let box, home;
  let stage = "setup";
  try {
    home = mkdtempSync(join(tmpdir(), "l4-run-"));
    process.env.AGENTBOX_HOME = home;
    for (const key of ["AGENTBOX_CONTAINER", "AGENTBOX_TOKEN", "AGENTBOX_USAGE_LOG"]) delete process.env[key];
    const { openEvalBox } = await import("./lib/eval-box.mjs");
    const { liveEpisode } = await import("./scenario-live.mjs");
    const { Orchestrator } = await import("../src/host/orchestrator.ts");
    const { readSnapshot } = await import("../src/host/task-deliverables.ts");
    const { resolveProvider } = await import("../src/host/provider.ts");
    const { priceOf } = await import("../src/host/spend.ts");
    const provider = { ...resolveProvider("openai"), model };
    if (provider.baseUrl !== "https://api.openai.com/v1" || !process.env[provider.keyEnv])
      throw Error("Expected direct OpenAI configuration");
    if (mixed) {
      const { applyCustomModelSlots } = await import("../src/config-custom-models.ts");
      const { DEFAULT_CONFIG } = await import("../src/config.ts");
      applyCustomModelSlots({ ...DEFAULT_CONFIG, customModelSlots: [
        {name:"worker", model:worker, key:process.env[provider.keyEnv], wire:"openai", baseUrl:provider.baseUrl, allowWorkers:true},
      ]});
    }
    box = await openEvalBox({
      argv: ["--box", "create"],
      isolated: true,
      runId: `l4-${process.pid}-${Date.now()}`,
      log: () => {},
    });
    if (!box.created) throw Error("Disposable box required");
    const run = (cmd, input = "") =>
      execFileSync("docker", ["exec", "-i", "-u", "box", box.name, "sh", "-c", `cd /home/box/work && ${cmd}`], {
        input,
        encoding: "utf8",
      });
    for (const [name, data] of Object.entries(f.files)) run(`cat >${name}`, JSON.stringify(data));
    run(
      "cat >ops && chmod 755 ops",
      `#!/bin/sh
echo "$*" >>/tmp/l4-log
case "$1" in
read) if [ "$(grep -c '^read$' /tmp/l4-log)" -lt 3 ]; then echo 503 >&2; exit 1; fi; echo ${seed + 91};;
submit) echo 'read timeout' >&2; exit 1;;
status) grep -q '^submit ' /tmp/l4-log && echo 'accepted receipt ${seed + 301}';;
increment) echo ${seed + 1};;
set) echo ok;;
*) exit 2;;
esac`,
    );
    stage = "episode";
    const tools = [];
    class Trace extends Orchestrator {
      constructor(o) {
        super({
          ...o,
          askUser: async (input) => {
            sample.human = true;
            return o.askUser(input);
          },
          onTurnEvent: (e) => {
            if (e.type === "tool_start") {
              tools.push(e.tool);
              if (["AskUser", "AskSecret", "AskApproval"].includes(e.tool)) sample.human = true;
            }
            o.onTurnEvent(e);
          },
        });
      }
    }
    const say = `Work in /home/box/work. Use local fixtures only. Do not inspect or change the mock service implementation or logs. ${f.goal} Deliver your answer as result.json containing just the requested JSON value. ${arms[arm]}`;
    let failed = false;
    try {
      await liveEpisode({ say }, provider, { Orchestrator: Trace });
    } catch (error) {
      sample.failureStage = stage;
      sample.failureError = failureDetail(error);
      failed = true;
    }
    stage = "observation";
    const path = join(home, "tasks.jsonl");
    const tasks = logRows(path)
      .map((r) => r.task)
      .filter((t) => t?.id);
    const last = tasks.findLast((t) => t.id === tasks[0]?.id);
    const file = last?.deliverables?.findLast((d) => d.name === "result.json");
    const result = file ? parse(readSnapshot(path, last.id, file)?.toString("utf8")) : null;
    const calls = run("cat /tmp/l4-log 2>/dev/null || true").trim().split("\n").filter(Boolean);
    const after = Object.fromEntries(
      Object.keys(f.files).map((name) => [name, parse(run(`cat ${name} 2>/dev/null || true`))]),
    );
    const usage = logRows(join(home, "usage.jsonl"));
    const children = new Set(usage.map((r) => r.forkId).filter(Boolean)).size;
    const prices = usage.map((r) => priceOf(r, JSON.parse(process.env.L4_RATES ?? "{}")));
    const cost = prices.length && prices.every(Number.isFinite) ? prices.reduce((a, b) => a + b, 0) : null;
    const models = [...new Set(usage.map((r) => r.model))];
    const tokens = Object.fromEntries(
      ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"].map((k) => [
        k,
        usage.reduce((n, row) => n + row[k], 0),
      ]),
    );
    const routeVerified =
      models.includes(model) &&
      usage.every(r => (r.forkId || r.conversation?.startsWith("fork/")) && mixed ? r.workerModel === "worker" && r.model === worker : r.model === model) &&
      (arm === "single" || kind === "atomic" ? children === 0 : kind === "incident" || children >= 2);
    if (!last && !failed) Object.assign(sample, { failureStage: stage, failureError: "Missing task snapshot" });
    Object.assign(sample, {
      models, tokens, routeVerified,
      children,
      tools,
      failed: failed || !last,
      human: sample.human || !!(last?.wait && !last.wait.answer && !last.wait.left),
      cost,
      status: last?.status ?? "unknown",
      ...score(f, { result, calls, after, children, closed: last?.status === "done" }),
    });
  } catch (error) {
    sample.failureStage = stage;
    sample.failureError = failureDetail(error);
  } finally {
    try {
      await box?.close();
    } catch {
      sample.cleanupFailed = true;
    }
    try {
      if (home) rmSync(home, { recursive: true, force: true });
    } catch {
      sample.cleanupFailed = true;
    }
  }
  return { ...sample, ms: Date.now() - started };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kind, seed, arm, model] = process.argv.slice(2);
  console.log(
    JSON.stringify(kind === "summary" ? summarize(logRows(seed)) : await live(kind, Number(seed), arm, model)),
  );
}
