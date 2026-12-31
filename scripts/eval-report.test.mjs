/** The eval command on the stand-in: a second run costs nothing, and a stand-in's page cannot be filed as a result (INV-1772). */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "./eval-report.mjs";
import { SCENARIOS } from "./scenario-live.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const collect = async argv => {
  const lines = [];
  const code = await main(argv, line => lines.push(line));
  return { code, text: lines.join("\n") };
};

test("run --fake writes a record and a page marked as no measurement; run again offline, every call comes from the cache", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inv1772-cli-"));
  try {
    const common = ["run", "--fake", "--wrong", "0.3", "--only", "steward.", "--k", "2", "--cache", join(dir, "cache")];
    const first = await collect([...common, "--out", join(dir, "a.json"), "--report", join(dir, "a.md")]);
    assert.equal(first.code, 0, first.text);
    const a = JSON.parse(readFileSync(join(dir, "a.json"), "utf8"));
    assert.equal(a.fake, true);
    assert.ok(a.calls.made === a.tasks.length * 2 && a.calls.cached === 0, JSON.stringify(a.calls));
    assert.match(readFileSync(join(dir, "a.md"), "utf8"), /^<!-- eval-report: REPORT-\d{4}-\d{2}-\d{2}\n {5}measured: no /);

    const second = await collect([...common, "--offline", "--out", join(dir, "b.json")]);
    const b = JSON.parse(readFileSync(join(dir, "b.json"), "utf8"));
    assert.deepEqual(b.calls, { made: 0, cached: a.calls.made }, "the re-run made no call");
    assert.deepEqual(b.tasks, a.tasks);
    assert.match(second.text, /NOT A MEASUREMENT/, "with no --report the page is printed, still labelled");

    // The judges ran after the attempts, on the stand-in too, and are on the record with who they were.
    assert.deepEqual(a.judges.model, { provider: "fake", model: "deterministic stand-in" });
    assert.equal(a.judges.verdicts.length, a.tasks.length * 2, "every steward attempt has a question");
    assert.deepEqual(b.judges.calls, { made: 0, cached: a.judges.calls.made });
    const { judges: _dropped, ...bare } = b;
    writeFileSync(join(dir, "c.json"), JSON.stringify(bare));
    const judged = await collect(["judge", join(dir, "c.json"), "--fake", "--offline", "--cache", join(dir, "cache")]);
    assert.match(judged.text, /0 calls made/, "a record judged later is asked the same questions, from the cache");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "c.json"), "utf8")).judges.verdicts, a.judges.verdicts);
    await assert.rejects(collect(["label-sheet", join(dir, "a.json"), "--out", join(dir, "sheet.jsonl")]), /no judged output of a real model/, "a stand-in's outputs are not put in front of a person to label");
    await assert.rejects(collect(["judge", join(dir, "a.json")]), /stand-in's/, "nor in front of a real judge");

    const again = await collect(["report", join(dir, "b.json"), "--baseline", join(dir, "a.json")]);
    assert.match(again.text, /not comparable\*\* \| one side was answered by a stand-in/, "two stand-in runs are not a comparison of anything");
    assert.match((await collect(["trend", "--dir", dir])).text, /No evaluation results/, "only files named eval-*.json are results");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stand-in's page is refused in docs/evals/, and plan counts calls without making any", async () => {
  const target = join(root, "docs/evals/REPORT-2099-01-01.md");
  await assert.rejects(collect(["run", "--fake", "--only", "steward.", "--k", "1", "--report", target]), /may not be written into docs\/evals/);
  assert.equal(existsSync(target), false);
  const plan = await collect(["plan", "--only", "steward.", "--k", "3"]);
  const [, tasks, calls, judgeCalls] = /^(\d+) tasks from the test split × 3 attempts: at most (\d+) model calls, and (\d+) judge calls after them/.exec(plan.text);
  assert.equal(Number(calls), Number(tasks) * 3);
  assert.equal(Number(judgeCalls), Number(tasks) * 3, "one judge question per steward attempt");
  assert.match((await collect(["plan", "--only", "skill.", "--k", "3"])).text, /and 0 judge calls/, "which skill was opened is decided by code alone");
  await assert.rejects(collect(["plan", "--split", "train"]), /--split needs dev or test/);
});

test("the scenario tasks ask what the live scenarios ask", async () => {
  const { loadCorpus } = await import("../src/evals/corpus.ts");
  const corpus = loadCorpus(join(root, "evals/corpus"));
  for (const task of [...corpus.dev, ...corpus.test].filter(one => one.source.kind === "scenario")) {
    const name = task.source.ref.split("#")[1];
    assert.equal(task.input.says, SCENARIOS.find(scenario => scenario.name === name)?.say, `${task.id} has drifted from scripts/scenario-live.mjs#${name}`);
  }
});

test("paired requires distinct explicit approval before reading a plan or provider credentials", async () => {
  const args = ["paired", "--out", "unused", "--provider", "fixture", "--plan", "absent.json"];
  await assert.rejects(main(args), /approve-microusd/);
  await assert.rejects(main([...args, "--approve-microusd", "0"]), /approve-microusd/);
  await assert.rejects(main([...args, "--approve-microusd", "1", "--approve-microusd", "9"]), /invalid paired/);
  await assert.rejects(main([...args, "--fake", "--approve-microusd", "1"]), /invalid paired/);
});

test("paired command keeps installation instructions out of requests and independent results out of prompts", async () => {
  const { createServer } = await import("node:http");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const dir = mkdtempSync(join(tmpdir(), "paired-command-"));
  const requests = [];
  let interrupt;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      requests.push(body);
      if (interrupt) { interrupt.kill("SIGTERM"); return; }
      const message = { id: "fixture", model: "sample-model", type: "message", role: "assistant", content: [], stop_reason: null,
        usage: { input_tokens: 8, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } };
      const events = [
        { type: "message_start", message },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "done" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(events.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const input = join(dir, "input.json"), target = join(dir, "result.json"), instructions = join(dir, "instructions.md");
    writeFileSync(instructions, "private-instruction-fixture");
    writeFileSync(input, JSON.stringify({
      model: "sample-model", rates: { input: 1, output: 3, read: 1, write: 1 },
      limits: { cost: 100000, perRoot: 50000, rounds: 1, timeoutMs: 30000 },
      gate: { minimum: 2, margin: 0.01, saving: 0.1 },
      roots: [{ id: "case", split: "dev", family: "sample", project: "one", applicable: true, initial: "Write the reference", fault: "none", expected: "independent-check-fixture" }],
    }));
    const env = { HOME: dir, TMPDIR: dir, AGENTBOX_HOME: dir, AGENTBOX_INSTRUCTIONS: instructions, AGENTBOX_SUMMARY_PROVIDER: "invalid",
      AGENTBOX_MODEL: "sample-model", AGENTBOX_API_KEY: "fixture-only", AGENTBOX_CONTEXT_WINDOW: "10000", AGENTBOX_MAX_TOKENS: "1000",
      AGENTBOX_BASE_URL: "http://127.0.0.1:" + server.address().port };
    await promisify(execFile)(process.execPath, ["--experimental-transform-types", join(root, "scripts/eval-report.mjs"), "paired",
      "--plan", input, "--provider", "custom", "--approve-microusd", "100000", "--out", target], { env });
    assert.equal(requests.length, 2);
    assert.doesNotMatch(requests.join(""), /private-instruction-fixture|independent-check-fixture/);
    const report = JSON.parse(readFileSync(target, "utf8"));
    assert.equal(report.cost, 22);
    assert.ok(report.history[0].rows.every(row => row.status === "pending"));
    assert.equal(report.rounds[0].reason, "insufficient");
    assert.doesNotMatch(JSON.stringify(report), /fixture-only|independent-check-fixture/);
    const stopped = join(dir, "interrupted.json");
    const exit = new Promise(resolve => {
      interrupt = execFile(process.execPath, ["--experimental-transform-types", join(root, "scripts/eval-report.mjs"), "paired",
        "--plan", input, "--provider", "custom", "--approve-microusd", "100000", "--out", stopped], { env }, resolve);
    });
    assert.ok(await exit);
    const partial = JSON.parse(readFileSync(stopped, "utf8"));
    assert.equal(partial.cost, partial.maximum);
    assert.equal(partial.history[0].rows[0].status, "failed");
    assert.equal(requests.length, 3);
    assert.ok(!readdirSync(dir).some(name => name.startsWith("paired-eval-")));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
