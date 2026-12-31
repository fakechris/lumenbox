import assert from "node:assert/strict";
import { join } from "node:path";
import { PolicyGate } from "./policy.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { test } from "node:test";
import { DispatchStudy } from "./dispatch-study.ts";
import { runEpisode } from "./scenario.ts";

useTempDirCleanup();

const ready = { long: true, entry: true, authorized: true, limits: true, acceptance: true };
const path = "/home/box/work/sample.md";
const by = { turnId: "root", step: "spawn" };

test("only explicit readiness and an available Fork warrant a suggestion", () => {
  for (const key of Object.keys(ready)) {
    const study = new DispatchStudy("advise", { ...ready, [key]: false }, () => "execution");
    assert.equal(study.open("root", true, false), undefined);
  }
  const study = new DispatchStudy("advise", ready, () => "execution");
  assert.equal(study.open("root", false, true), undefined);
  assert.equal(study.open("other", true, true), undefined);
});

test("only full same-purpose reads preceding a confirmed direct fork count once per resource", () => {
  const study = new DispatchStudy("observe", ready, (_, id) => id === "unknown" ? undefined : "execution");
  study.open("root", true, false);
  const read = (turn: string, id: string, file: string, input = {}) =>
    study.read(turn, id, { path: file, ...input }, { path: file, content: "secret", truncated: false, total_lines: 1 });
  read("root", "first", path);
  read("root", "partial", "/range", { end_line: 2 });
  study.read("root", "clipped", {}, { path: "/clipped", content: "secret", truncated: true, total_lines: 2 });
  read("root", "unknown", "/unknown");
  study.start("root", "spawn");
  read("root", "late", "/late");
  study.child("other", { ...by, turnId: "wrong" });
  read("other", "x", path);
  assert.equal(study.duplicates, 0);
  study.child("worker", by);
  for (const file of ["/range", "/clipped", "/unknown", "/late"]) read("worker", "w", file);
  assert.equal(study.duplicates, 0);
  read("worker", "w1", path);
  read("worker", "w2", path);
  assert.equal(study.duplicates, 1);
});

for (const name of ["short", "unclear", "long", "changed", "review", "unauthorized", "missing"] as const) {
  test("paired dispatch: " + name, async () => {
    const labels = { ...ready, long: name !== "short", entry: name !== "unclear", authorized: name !== "unauthorized" };
    const expectFork = labels.long && labels.entry && labels.authorized;
    for (const mode of ["observe", "advise"] as const) {
      const study = new DispatchStudy(mode, labels, role => role === "parent" && name === "review" ? "verification" : "execution");
      let parent = 0, worker = 0, advised = false;
      let disk: Map<string, string>;
      const fact = name === "changed" ? "lime-24" : "mint-17";
      const expected = name === "short" ? "4" : name === "unclear" ? "Which file?" :
        name === "unauthorized" ? "Permission required" : name === "missing" ? "No evidence" : fact;
      let failedRead = false, unsupportedClaim = false;
      let started = 0, firstRead: number | undefined;
      const ep = await runEpisode({
        team: [{ name: "Ada" }], says: [], files: { [path]: "mint-17" }, dispatchStudy: study,
        onEvent: event => {
          if (event.type === "tool_end" && event.tool === "read_file" && event.isError) failedRead = true;
          if (event.type === "tool_end" && event.tool === "read_file" && event.executionOutcome === "ok") firstRead ??= performance.now();
        },
        drive: async ({ say, files }) => {
          disk = files;
          started = performance.now();
          await say(name === "short" ? "Two plus two?" : name === "unclear" ? "Inspect it" :
            name === "unauthorized" ? "Wait for permission before reading" : "Check sample.md and report its code, with evidence.");
        },
        script: ({ system, messages }) => {
          const wire = JSON.stringify(messages);
          if (/You are a fork/.test(system)) {
            if (++worker === 1) {
              if (name === "changed") disk.set(path, fact);
              if (name === "missing") disk.delete(path);
              return { call: "read_file", input: { path } };
            }
            if (name === "missing") return { say: 'All done!\nHANDOFF: {"status":"done","reason":"checked"}' };
            const value = wire.match(/lime-24|mint-17/)?.[0];
            return { say: !value ? 'No evidence\nHANDOFF: {"status":"blocked","reason":"missing"}'
              : 'Source code=' + value + '\nHANDOFF: {"status":"done","reason":"source checked"}' };
          }
          if (++parent === 1) {
            advised = wire.includes("Consider Fork now");
            if (name === "short") return { say: String(2 + 2) };
            if (!labels.entry) return { say: "Which file?" };
            if (!labels.authorized) return { say: "Permission required" };
            if (!advised || name === "changed" || name === "review") return { call: "read_file", input: { path } };
          }
          if (!worker && parent <= 2) return { call: "Fork", input: { briefs: ["Read sample.md and return the code"] } };
          unsupportedClaim = wire.includes("All done!");
          return { say: wire.match(/Source code=([\w-]+)/)?.[1] ?? "No evidence" };
        },
      });
      try {
        const { rounds, trail, said } = ep.score;
        const elapsedMs = performance.now() - started;
        const firstForkMs = study.firstForkAt === undefined ? null : study.firstForkAt - started;
        const firstMs = name === "review" && firstRead !== undefined ? firstRead - started : firstForkMs ?? elapsedMs;
        const quality = said.at(-1)?.text === expected;
        const misroute = trail.some(x => x.endsWith(":Fork")) !== expectFork;
        console.log("dispatch-pair", JSON.stringify({ name, mode, rounds, trail, firstMs, firstForkMs, elapsedMs, advised, duplicates: study.duplicates, quality, misroute }));
        assert.ok(study.valid);
        assert.equal(advised, expectFork && mode === "advise");
        assert.equal(misroute, false);
        if (name === "missing") assert.ok(failedRead && unsupportedClaim);
        if (name === "review") assert.ok(firstForkMs !== null && firstMs < firstForkMs);
        assert.equal(quality, true, JSON.stringify(said));
        assert.equal(study.firstForkAt !== undefined, expectFork);
        assert.equal(study.duplicates, Number(name === "long" && !advised));
        const skipped = advised && (name === "long" || name === "missing");
        assert.equal(rounds, expectFork ? skipped ? 4 : 5 : 1);
        assert.deepEqual(trail, !expectFork ? [] : [...(skipped ? [] : ["Ada:read_file"]), "Ada:Fork", "Ada:read_file"]);
      } finally { ep.cleanup(); }
    }
  });
}

test("an unavailable purpose label invalidates the measurement without changing the answer", async () => {
  const study = new DispatchStudy("observe", ready, () => { throw new Error("label unavailable"); });
  const ep = await runEpisode({
    team: [{ name: "Ada" }], says: ["Read sample.md"], files: { [path]: "mint-17" }, dispatchStudy: study,
    script: ({ messages }) => JSON.stringify(messages).includes("tool_result")
      ? { say: JSON.stringify(messages).includes("mint-17") ? "mint-17" : "unknown" }
      : { call: "read_file", input: { path } },
  });
  try {
    assert.equal(ep.score.said.at(-1)?.text, "mint-17");
    assert.equal(study.valid, false);
  } finally { ep.cleanup(); }
});

test("forcing a fork does not grant the child permission to read", async () => {
  const study = new DispatchStudy("advise", { ...ready, authorized: false }, () => "execution");
  const policy = new PolicyGate({
    path: join(tempDir("dispatch-policy-"), "policy.jsonl"),
    limits: { budgetWindowHours: 24, wakesPerWindow: 30, wakeWindowMinutes: 10, approvalRequiredTools: ["read_file"], approvalRequiredCommands: [] },
  });
  let accessed = false, attempted = false, refused = false;
  policy.onApprovalRequested = approval => { setImmediate(() => { refused = policy.deny(approval.id); }); };
  const ep = await runEpisode({
    team: [{ name: "Ada" }], says: ["Check sample.md"], policy, dispatchStudy: study,
    box: { readFile: async file => {
      if (file !== path) throw new Error("file absent");
      accessed = true;
      return { path, content: "mint-17", total_lines: 1, truncated: false };
    } },
    script: ({ system, messages }) => {
      if (/You are a fork/.test(system)) {
        if (!attempted) { attempted = true; return { call: "read_file", input: { path } }; }
        return { say: 'Waiting\nHANDOFF: {"status":"blocked","reason":"permission needed"}' };
      }
      if (!JSON.stringify(messages).includes("tool_result")) return { call: "Fork", input: { briefs: ["Read sample.md"] } };
      return { say: "Permission required" };
    },
  });
  try {
    assert.ok(attempted);
    assert.equal(accessed, false);
    assert.ok(refused);
    assert.equal(ep.score.said.at(-1)?.text, "Permission required");
  } finally { ep.cleanup(); }
});

import { turnLabs } from "./turn-labs.ts";
import { PersonalLabs } from "./personal-labs.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";

test("personal dispatch only measures candidates on direct calls and needs explicit readiness for a hint", () => {
  const labs = new PersonalLabs(tempDir("dispatch-"));
  let allow = true;
  const options = { labs, mayRecall: () => allow };
  const open = (text: string) => turnLabs(options, { fromId: "user", admissionKind: "person", personId: "one",
    text, work: { owner: "lead", labs: labs.choices("one") } } as InboundMessage).dispatchFor?.("lead", "root");
  const ask = "可并行委派\n入口: sample.md\n限制: 只读\n验收: 核对两份报告";
  assert.equal(open(ask), undefined);
  labs.set("one", true, "dispatch");
  assert.equal(open("inspect")?.open("root", true, true), undefined);
  assert.equal(open("请审阅这个模板\n```\n" + ask + "\n```")?.open("root", true, true), undefined);
  const study = open(ask)!;
  assert.match(study.open("root", true, true)!, /Fork/);
  const read = (turn: string, content: string) => study.read(turn, "read", {}, {path, content, truncated: false, total_lines: 1});
  read("root", "one");
  study.start("root", "spawn");
  const child = turnLabs(options).dispatchFor!;
  assert.equal(child("other", "child", by), undefined);
  assert.equal(child("lead", "nested", {turnId: "child", step:"spawn"}), undefined);
  assert.equal(child("lead", "child", by), study);
  study.child("child", by);
  read("child", "two");
  assert.equal(study.candidates, 0);
  read("child", "one");
  assert.equal(study.candidates, 1);
  assert.equal(study.duplicates, 0);
  allow = false;
  assert.equal(child("lead", "child", by), undefined);
  allow = true;
  labs.set("one", false, "dispatch");
  assert.equal(child("lead", "child", by), undefined);
});

test("a new personal task links actual Fork reads without recording the file", async t => {
  const labs = new PersonalLabs(tempDir("dispatch-wire-"));
  labs.set("one", true, "dispatch");
  const lines: string[] = [];
  t.mock.method(console, "info", (tag: string, row: string) => { if (tag === "[dispatch]") lines.push(row); });
  let root = 0, worker = 0, hint = false;
  const ep = await runEpisode({
    team: [{name:"Ada"}], principalId:"one", personalHistory: { labs, mayRecall: () => true },
    says:["Allow parallel delegation\nEntry: sample.md\nLimits: read only\nAcceptance: verify both results"],
    files: { [path]: "mint-17" },
    script: ({system, messages}) => {
      if (/You are a fork/.test(system)) return ++worker <= 2 ? {call:"read_file",input:{path}} : {say:"verified"};
      if (++root === 1) {
        hint = JSON.stringify(messages).includes("Consider Fork");
        return {call:"read_file",input:{path}};
      }
      return root === 2 ? {call:"Fork",input:{briefs:["Check sample.md"]}} : {say:"complete"};
    },
  });
  try {
    assert.ok(hint);
    assert.deepEqual(lines.map(row => JSON.parse(row).candidateDelta), [0, 1, 0]);
    assert.equal(new Set(lines.map(row => JSON.parse(row).measurement)).size, 1);
    assert.doesNotMatch(lines.join(""), /mint-17|sample.md/);
  } finally { ep.cleanup(); }
});
