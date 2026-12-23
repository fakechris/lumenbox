// PROTOTYPE (INV-3508), scheme B2. Cuts every write of the last step of each operation, reopens twice, checks what is left.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const step = (dir, name, cut) => { const out = spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", "proto/b2-bench.ts", dir, "step", name], { encoding: "utf8", env: { ...process.env, PROTO_CUT_AFTER: cut ? String(cut) : "" } }); return { killed: out.signal === "SIGKILL", data: out.stdout.trim() ? JSON.parse(out.stdout.trim().split("\n").at(-1)) : undefined }; };
const scenarios = { person: ["person"], ask: ["person", "ask"], answer: ["person", "ask", "answer"], stop: ["person", "ask", "stop"], "late result": ["person", "ask", "stop", "late"], "answer after stop, cut in stop": ["person", "ask", "stop"], requeue: ["person", "ask", "requeue"] };
let cuts = 0, bad = 0;
for (const [name, phases] of Object.entries(scenarios)) {
  const probe = mkdtempSync(join(tmpdir(), "b2-")); let n = 0, whole;
  for (const phase of phases) n = step(probe, phase).data.writes;
  whole = step(probe, "check").data.state;
  const before = mkdtempSync(join(tmpdir(), "b2-")); for (const phase of phases.slice(0, -1)) step(before, phase); const untouched = phases.length > 1 ? step(before, "check").data.state : { requests: null, delegations: null, inbox: null };
  for (let cut = 1; cut <= n; cut += 1) {
    const dir = mkdtempSync(join(tmpdir(), "b2-"));
    for (const phase of phases.slice(0, -1)) step(dir, phase);
    const died = step(dir, phases.at(-1), cut).killed, first = step(dir, "check").data, second = step(dir, "check").data;
    const as = JSON.stringify(first.state) === JSON.stringify(untouched) ? "as before the operation" : JSON.stringify(first.state) === JSON.stringify(whole) ? "the whole operation" : "SOMETHING IN BETWEEN";
    const problems = [...first.problems, ...(JSON.stringify(first) !== JSON.stringify(second) ? ["the second reopen changed the state"] : []), ...(as === "SOMETHING IN BETWEEN" ? [as] : [])];
    cuts += 1; if (problems.length) bad += 1;
    console.log(JSON.stringify({ scenario: name, cut: `${cut}/${n}`, died, left: as, problems }));
  }
}
console.log(`\n${cuts} cuts; ${bad} left a problem; recovery code run: none (reopening the store is the recovery)`);
