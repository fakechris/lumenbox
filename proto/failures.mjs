// PROTOTYPE (INV-3508). (1) An ask that throws after its n-th write, and what the same process then saves. (2) Two copies of the state, loaded independently, updating one request.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const args = (mode, dir, ...rest) => ["--experimental-transform-types", "--no-warnings", "proto/step.ts", mode, dir, ...rest];
const run = (mode, dir, phase, arg, env = {}) => { const out = spawnSync(process.execPath, args(mode, dir, phase, ...(arg ? [arg] : [])), { encoding: "utf8", env: { ...process.env, ...env } }); return JSON.parse(out.stdout.trim().split("\n").at(-1)); };
const brief = works => works.map(w => `${w.status} peers=[${w.peers}] delegations=[${w.delegations.map(d => `${d.to}:${d.why}`)}]`).join("; ");
const asks = snap => snap.all.filter(r => r.agent !== "ada").map(r => r.agent).sort().join(",");

console.log("== an ask that throws after its n-th write, then the same process saves again ==");
for (const [mode, how] of [["A"], ["B"], ["B", "reload"]]) for (let n = 1; n <= 3; n += 1) {
  const dir = mkdtempSync(join(tmpdir(), "proto-"));
  run(mode, dir, "person");
  const failed = run(mode, dir, "ask-fails", how, { PROTO_THROW_AFTER: String(n) });
  const stored = run(mode, dir, "noop");
  const w = stored.works[0], kept = asks(stored);
  const verdict = !failed.thrown ? "did not throw" : w.peers.length === 0 && w.delegations.length === 0 && !kept ? "nothing of the ask is stored" :
    w.delegations.length === 1 && kept === "bo" ? "the whole ask is stored" : "PART of the ask is stored";
  console.log(JSON.stringify({ mode: mode + (how ? "+reload" : ""), throwAfter: `${n}/3`, thrown: !!failed.thrown, memoryAfterThrow: brief(failed.memory), storedAfterNextSave: brief(stored.works), asksKept: kept, verdict }));
}

console.log("== two copies loaded independently, both ask under one request ==");
for (const mode of ["A", "Bu", "B"]) {
  const dir = mkdtempSync(join(tmpdir(), "proto-"));
  run(mode, dir, "person");
  const late = spawn(process.execPath, args(mode, dir, "ask-late", "cy"), { stdio: ["ignore", "pipe", "inherit"] });
  let out = ""; late.stdout.on("data", chunk => { out += chunk; });
  while (!existsSync(join(dir, "cy.loaded"))) await new Promise(r => setTimeout(r, 20));
  run(mode, dir, "ask");                      // the other copy asks bo and commits
  writeFileSync(join(dir, "go"), "");
  await new Promise(r => late.on("exit", r));
  const stored = run(mode, dir, "noop"), w = stored.works[0];
  const lost = stored.all.filter(r => r.agent !== "ada" && !w.delegations.some(d => d.id === r.id)).map(r => r.agent);
  console.log(JSON.stringify({ mode, second: JSON.parse(out.trim().split("\n").at(-1)).out, stored: brief(stored.works), asksKept: asks(stored), delegationLostFor: lost }));
}
