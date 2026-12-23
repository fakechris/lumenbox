// PROTOTYPE (INV-3508). Cuts the process after every completed append of one step, restarts twice, and checks what is left.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const step = (mode, dir, phase, cut, atCommit) => {
  const out = spawnSync(process.execPath, ["--experimental-transform-types", "--no-warnings", "proto/step.ts", mode, dir, phase],
    { encoding: "utf8", env: { ...process.env, PROTO_CUT_AFTER: cut ? String(cut) : "", PROTO_CUT_AT_COMMIT: atCommit ? String(atCommit) : "" } });
  const line = out.stdout.trim().split("\n").filter(Boolean).at(-1);
  return { killed: out.signal === "SIGKILL", data: line ? JSON.parse(line) : undefined, err: out.stderr.trim().split("\n").filter(l => /^(ask|answer):/.test(l)) };
};
const scenarios = { person: ["person"], ask: ["person", "ask"], answer: ["person", "ask", "answer"], "answer after stop": ["person", "ask", "stop", "answer"], stop: ["person", "ask", "stop"],
  "late result": ["person", "ask", "stop", "late"], requeue: ["person", "ask", "requeue"], "answered with an ask unstarted": ["person", "ask", "finish"], "result after answered": ["person", "ask", "finish", "answer"] };

function check(name, snap) {
  const problems = [], work = snap.works[0], rows = snap.rows;
  if (name === "person" && !work) return [...(snap.cards ? ["a task card with no request and no message behind it"] : []), ...(snap.all.length ? ["a message kept with no request"] : [])];
  if (!work) return ["the request is gone"];
  if (work.status !== "cancelled" && !snap.all.some(r => r.id === "m1")) problems.push("the request stands, the person's message is not kept");
  if (snap.all.some(r => r.origin === "host:superseded-result")) problems.push("the trace of a dropped result is left queued as a message");
  if (name === "requeue" && snap.all.filter(r => r.agent === "bo").length !== 1) problems.push(`the interrupted message is kept ${snap.all.filter(r => r.agent === "bo").length} times`);
  const ids = snap.all.map(r => r.id);
  if (new Set(ids).size !== ids.length) problems.push("duplicate pending rows of one message");
  const asks = rows.filter(r => r.from === "ada"), results = rows.filter(r => r.from === "bo" || r.settles);
  for (const ask of asks) if (!work.delegations.some(d => d.id === ask.id)) problems.push("ask kept, delegation not recorded");
  for (const d of work.delegations) {
    if (d.why === "open" && !asks.some(a => a.id === d.id)) problems.push("delegation open, its ask lost");
    if (d.why === "returned" && !rows.some(r => r.id === d.ref)) problems.push("settled as returned, the result is not kept (wrong settlement)");
  }
  for (const r of results) for (const id of r.settles ?? []) if (work.delegations.find(d => d.id === id)?.why === "open") problems.push("result kept, delegation not settled");
  if (work.peers.includes("bo") && work.delegations.length === 0 && asks.length === 0) problems.push("membership left with nothing asked");
  if (name.includes("stop")) {
    // A stop cut before its commit did not happen; one that happened in part is the problem.
    if (work.status !== "cancelled" && (name !== "stop" || work.delegations.some(d => d.why !== "open"))) problems.push("a stopped request is not stopped after restart");
    if (rows.some(r => r.work === work.id && r.from === "bo")) problems.push("a result is queued as work of a stopped request");
  }
  return problems;
}

const modes = process.argv.slice(2).length ? process.argv.slice(2) : ["A", "B"];
const summary = [];
const upTo = (mode, phases, cut, atCommit) => { const dir = mkdtempSync(join(tmpdir(), "proto-")); for (const phase of phases.slice(0, -1)) step(mode, dir, phase); return { dir, died: step(mode, dir, phases.at(-1), cut, atCommit).killed }; };
const quiet = {};
function settle(mode, name, dir, label, died, extra = {}) {
  const first = step(mode, dir, "recover").data, second = step(mode, dir, "recover").data;
  const a = JSON.stringify([first.works, first.rows, first.all]), b = JSON.stringify([second.works, second.rows, second.all]);
  const problems = [...check(name, first).map(p => `after 1st restart: ${p}`), ...check(name, second).map(p => `after 2nd restart: ${p}`),
    ...(a !== b ? ["the second restart changed the state"] : []), ...(second.appends > quiet[mode + name] ? [`the second restart wrote ${second.appends - quiet[mode + name]} more record(s) than a restart with nothing to repair`] : [])];
  const repaired = Math.max(0, first.appends - quiet[mode + name]);
  summary.push({ mode, scenario: name, cut: label, died, repaired, ...extra, problems });
  console.log(JSON.stringify(summary.at(-1)));
  return first.appends;
}
for (const mode of modes) for (const [name, phases] of Object.entries(scenarios)) {
  const probe = mkdtempSync(join(tmpdir(), "proto-"));
  let n = 0;
  for (const phase of phases) n = step(mode, probe, phase).data.appends;
  // What a restart writes when nothing was cut: the baseline a repair is measured against.
  step(mode, probe, "recover"); quiet[mode + name] = step(mode, probe, "recover").data.appends;
  for (let cut = 1; cut <= n; cut += 1) {
    const { dir, died } = upTo(mode, phases, cut);
    const repaired = settle(mode, name, dir, `${cut}/${n}`, died);
    // The repair itself is cut at each of its writes, then two more restarts.
    for (let again = 1; again <= repaired; again += 1) {
      const { dir: other } = upTo(mode, phases, cut);
      const killed = step(mode, other, "recover", again).killed;
      settle(mode, name, other, `${cut}/${n}`, killed, { recoveryCut: `${again}/${repaired}` });
    }
  }
  // Killed just after each COMMIT of the last step, before anything was said about it (store modes only).
  if (mode !== "A") for (let at = 1; at < 20; at += 1) {
    const { dir, died } = upTo(mode, phases, 0, at);
    if (!died) break;
    settle(mode, name, dir, `after commit ${at}`, died, { afterCommit: true });
  }
}
const bad = summary.filter(row => row.problems.length);
console.log(`\n${summary.length} cuts (${summary.filter(r => r.recoveryCut).length} of them inside recovery, ${summary.filter(r => r.afterCommit).length} just after a commit); ${bad.length} left a problem: ` + JSON.stringify(Object.fromEntries(modes.map(m => [m, bad.filter(r => r.mode === m).length]))) +
  "; cuts where recovery had to write: " + JSON.stringify(Object.fromEntries(modes.map(m => [m, summary.filter(r => r.mode === m && !r.recoveryCut && r.repaired > 0).length]))));
