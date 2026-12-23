// PROTOTYPE (INV-3508), scheme B2. Every operation is cut after each of its writes (before COMMIT) and once just after its
// COMMIT (before anything was said about it); the store is reopened twice and checked. A process that died after the commit
// must find, in what a restart publishes, everything it never said.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const step = (dir, name, env = {}) => { const out = spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", "proto/b2-bench.ts", dir, "step", name], { encoding: "utf8", env: { ...process.env, PROTO_CUT_AFTER: "", PROTO_CUT_AT_COMMIT: "", ...env } }); return { killed: out.signal === "SIGKILL", data: out.stdout.trim() ? JSON.parse(out.stdout.trim().split("\n").at(-1)) : undefined }; };
const scenarios = { person: ["person"], ask: ["person", "ask"], answer: ["person", "ask", "answer"], stop: ["person", "ask", "stop"], "result after stop": ["person", "ask", "stop", "late"],
  "result after the request was answered": ["person", "ask", "finish", "late"], "finish after stop": ["person", "ask", "stop", "finish"], "finish with a delegation open": ["person", "ask", "finish"], requeue: ["person", "ask", "requeue"] };
const fresh = (phases) => { const dir = mkdtempSync(join(tmpdir(), "b2-")); for (const phase of phases) step(dir, phase); return dir; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let before = 0, after = 0, bad = 0;
for (const [name, phases] of Object.entries(scenarios)) {
  const done = fresh(phases.slice(0, -1)), n = step(done, phases.at(-1)).data.writes, whole = step(done, "check").data;
  const untouched = step(fresh(phases.slice(0, -1)), "check").data.state;
  const report = (cut, died, first, second, expect) => {
    const left = same(first.state, untouched) ? "as before the operation" : same(first.state, whole.state) ? "the whole operation" : "SOMETHING IN BETWEEN";
    const problems = [...first.problems, ...(!same(first, second) ? ["the second reopen changed the state"] : []), ...(left !== expect && !same(untouched, whole.state) ? [`left ${left}, expected ${expect}`] : []),
      ...(expect === "the whole operation" && !same(first.republish, whole.republish) ? ["a restart does not publish what the dead process owed"] : [])];
    if (problems.length) bad += 1;
    console.log(JSON.stringify({ scenario: name, cut, died, left, problems }));
  };
  for (let cut = 1; cut <= n; cut += 1) {
    const dir = fresh(phases.slice(0, -1)), died = step(dir, phases.at(-1), { PROTO_CUT_AFTER: String(cut) }).killed;
    before += 1; report(`write ${cut}/${n}, before commit`, died, step(dir, "check").data, step(dir, "check").data, "as before the operation");
  }
  const dir = fresh(phases.slice(0, -1)), died = step(dir, phases.at(-1), { PROTO_CUT_AT_COMMIT: "1" }).killed;
  after += 1; report("just after commit", died, step(dir, "check").data, step(dir, "check").data, "the whole operation");
}
console.log(`\n${Object.keys(scenarios).length} scenarios; ${before} cuts before a commit, ${after} just after one; ${bad} left a problem; recovery code run: none`);
