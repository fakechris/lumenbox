import assert from "node:assert/strict";
import { test } from "node:test";
import { DispatchStudy } from "./dispatch-study.ts";
import { runEpisode } from "./scenario.ts";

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
    study.read(turn, id, { path: file, ...input }, "[read: full]\n\n" + file + "\n\nsecret");
  read("root", "first", path);
  read("root", "partial", "/range", { end_line: 2 });
  read("root", "unknown", "/unknown");
  study.start("root", "spawn");
  read("root", "late", "/late");
  study.child("other", { ...by, turnId: "wrong" });
  read("other", "x", path);
  assert.equal(study.duplicates, 0);
  study.child("worker", by);
  for (const file of ["/range", "/unknown", "/late"]) read("worker", "w", file);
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
      let started = 0;
      const ep = await runEpisode({
        team: [{ name: "Ada" }], says: [], files: { [path]: "mint-17" }, dispatchStudy: study,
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
              return { call: "read_file", input: { path } };
            }
            const value = wire.match(/lime-24|mint-17/)?.[0];
            return { say: name === "missing" || !value ? 'No evidence\nHANDOFF: {"status":"blocked","reason":"missing"}'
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
          return { say: wire.match(/Source code=([\w-]+)/)?.[1] ?? "No evidence" };
        },
      });
      try {
        const { rounds, trail, said } = ep.score;
        const firstMs = (study.firstForkAt ?? performance.now()) - started;
        const quality = said.at(-1)?.text === expected;
        const misroute = trail.some(x => x.endsWith(":Fork")) !== expectFork;
        console.log("dispatch-pair", JSON.stringify({ name, mode, rounds, trail, firstMs, advised, duplicates: study.duplicates, quality, misroute }));
        assert.equal(advised, expectFork && mode === "advise");
        assert.equal(misroute, false);
        assert.equal(quality, true, JSON.stringify(said));
        assert.equal(study.firstForkAt !== undefined, expectFork);
        assert.equal(study.duplicates, Number((name === "long" || name === "missing") && !advised));
        const skipped = advised && (name === "long" || name === "missing");
        assert.equal(rounds, expectFork ? skipped ? 4 : 5 : 1);
        assert.deepEqual(trail, !expectFork ? [] : [...(skipped ? [] : ["Ada:read_file"]), "Ada:Fork", "Ada:read_file"]);
      } finally { ep.cleanup(); }
    }
  });
}
