/** Negative controls for the recovery tests. Mutations run only in disposable copies. */
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { underOsNetworkDeny } from "./test-sandbox.mjs";
import { hermeticEnv } from "./test-env.mjs";

const source = fileURLToPath(new URL("../", import.meta.url));
const mutants = [
  { name: "interrupt-independent-wait", file: "src/agents/work-transition.ts", from: "dropped && waitingOnDependency(next)", to: "dropped", witness: "restart loses the job watcher", test: "src/agents/work-attention.test.ts" },
  { name: "overwrite-wait-on-lost-notice", file: "src/agents/work-attention.ts", from: "value && mayReportLostNotice(value)", to: "value", witness: "a failed delegation notice cannot displace", test: "src/host/abandoned-turn.test.ts" },
  { name: "finish-over-confirmation", file: "src/agents/work-attention.ts", from: 'current?.status !== "running" || !sameRequest(current, stamp)', to: "!current || !sameRequest(current, stamp)", witness: "only the live task and generation", test: "src/agents/work-attention.test.ts" },
  { name: "forget-send-before-dispatch", file: "src/host/delivery-recovery.ts", from: 'this.record(delivery, view.title, "sending", by,', to: 'if (false) this.record(delivery, view.title, "sending", by,', witness: "SIGKILL after recipient acceptance", test: "src/host/send-recovery.sweep.ts" },
  { name: "trust-command-log-progress", file: "src/host/progress.ts", from: "if (state === \"ok\" && !outcome.isError)", to: "if (true)", witness: "changing logs never renew", test: "src/host/progress.test.ts" },
  { name: "renew-goal-on-output", file: "src/host/progress.ts", from: "rounds.flatMap(r => [...r.signatures", to: "rounds.flatMap(r => [r.resultHash, ...r.signatures", witness: "a change of exit code resets a goal stall", test: "src/host/goal-loop.test.ts" },
  { name: "renew-continuous-work-on-output", file: "src/host/continuous-work.ts", from: "...(round.statuses ?? [])", to: "round.resultHash, ...(round.statuses ?? [])", witness: "rolling history still detects a stall", test: "src/host/continuous-work.test.ts" },
  { name: "drop-human-admission", file: "src/agents/recovery-identity.ts", from: 'message.admissionKind !== "person" && (message.admissionKind', to: 'true && (message.admissionKind' , witness: "a human request queued", test: "src/host/routine-recovery.test.ts" },
  { name: "infer-nondelivery-from-text", file: "src/channels/outbox-sender.ts", from: "!(error instanceof NotDelivered)", to: "!(error instanceof NotDelivered) && !/forbidden|timeout/i.test(String(error))", witness: "a post-dispatch exception", test: "src/channels/outbox-sender.test.ts" },
  { name: "forget-unknown-effect", file: "src/host/routine-incidents.ts", from: 'record.effect === "unknown"', to: 'false', witness: "unknown CLI actions", test: "src/host/routine-incidents.test.ts" },
  { name: "accept-unconfirmed-isolation", file: "src/host/routine-resources.ts", from: "return results.every(Boolean);", to: "return true;", witness: "unverified prior processes", test: "src/host/routine-recovery.test.ts" },
  { name: "stale-execution-owner", file: "src/host/routine-execution.ts", from: "current.boot !== extra.boot", to: "false", witness: "only the owning boot", test: "src/host/routine-recovery.test.ts" },
  { name: "forget-execution-on-child", file: "src/host/resume-shape.ts", from: "!turn.routineRunId && !(owner &&", to: "!(owner &&", witness: "step cleanup can retry", test: "src/host/routine-recovery.test.ts" },
  { name: "orphan-job-wake", file: "src/host/job-watch.ts", from: "if (inheritedRoutine(row))", to: "if (false)", witness: "the wake a job's end owes", test: "src/host/job-watch.test.ts" },
  { name: "mark-current-checkpoint-stale", file: "src/host/routine-authority.ts", from: "entry.policyGeneration === generation", to: "false", witness: "a resumed routine rebuilds only its own history", test: "src/host/routine-outcome.test.ts" },
  { name: "close-before-resume-admission", file: "src/host/orchestrator.ts", from: "this.bus.sendFromUser(agent.id, resumePrompt(turn.about, turn.at), {", to: 'this.turns?.end(turn.id, "resumed"); this.bus.sendFromUser(agent.id, resumePrompt(turn.about, turn.at), {', witness: "recovery admission failure", test: "src/host/admission-handoff.sweep.ts" },
  { name: "start-steering-before-record", file: "src/agents/bus.ts", from: "record?.(taken);", to: "this.inbox?.start(taken.map(message => message.admission)); record?.(taken);", witness: "SIGKILL at steering", test: "src/host/admission-handoff-kill-turn.sweep.ts" },
  { name: "dispatch-without-checkpoint", file: "src/host/resume.ts", from: 'this.append({ turnId, event: "pending", toolUseId, name, at: now.toISOString() }, true);', to: 'this.append({ turnId, event: "pending", toolUseId, name, at: now.toISOString() });', witness: "dispatch refuses to proceed", test: "src/host/ledger-faults.test.ts" },
  { name: "start-before-custody", file: "src/agents/bus.ts", from: "if (!this.deferredStart) custody.consume();", to: "custody.consume();", witness: "scenario: accepted request remains recoverable", test: "src/host/admission-handoff.sweep.ts" },
  { name: "skip-turn-begin", file: "src/host/turn.ts", from: "deps.turns?.begin({", to: "false && deps.turns?.begin({", witness: "a failed turn begin", test: "src/host/admission-handoff.sweep.ts" },
  { name: "lose-principal", file: "src/agents/bus.ts", from: "principalId: options.principalId,", to: "", witness: "a queued anonymous task", test: "src/host/admission-handoff.sweep.ts" },
  { name: "replay-unknown-effect", file: "src/host/turn.ts", from: "else if (canReplay(call.name, input))", to: "else if (true)", witness: "killed after dispatch and before the result", test: "src/host/resume-integration.test.ts" },
  { name: "settle-without-report", file: "src/host/fork-report.ts", from: "const saved = known ? forks!.handed(fork.id!, report, text, workId) : undefined;", to: "const saved = known ? true : undefined;", witness: "a restart-dropped fork leaves exactly one report on record", test: "src/host/ledger-faults.test.ts" },
  { name: "settle-unsaved-report", file: "src/host/fork-report.ts", from: "if (saved === false) {", to: "if (false) {", witness: "a report that cannot be saved does not close its fork's row", test: "src/host/fork-report.test.ts" },
  { name: "start-unrecorded-fork", file: "src/host/fork-tool.ts", from: "if (recorded === false) throw", to: "if (false) throw", witness: "a fork whose record cannot be written is not started", test: "src/host/fork.test.ts" },
  { name: "filter-unsaved-notice", file: "src/host/fork-report.ts", from: "remind(`${text}\\n\\n${UNSAVED}`, {});", to: "remind(`${text}\\n\\n${UNSAVED}`, { ...(fork.id !== undefined ? { forkReceipt: fork.id } : {}), id: report });", witness: "the second report cannot be saved", test: "src/host/fork-report.test.ts" },
  { name: "forget-unread-report", file: "src/host/fork-events.ts", from: "try { return held(fork); } catch { return true; }", to: "return false;", witness: "cleaning old fork history keeps a report a standing request has not read", test: "src/host/fork-report.test.ts" },
  { name: "act-by-having-taken-part", file: "src/agents/work-attention.ts", from: "if (value?.owner === participant) return true;", to: "if (value) return value.owner === participant || value.peers.includes(participant);", witness: "having taken part once does not start the member again", test: "src/host/job-watch-host.test.ts" },
  { name: "told-may-act", file: "src/agents/bus.ts", from: "&& !this.workAttention!.valid(linked, target.id), work", to: "&& false, work", witness: "a member who was only told cannot act under the request", test: "src/host/lifecycle-acceptance.test.ts" },
  { name: "repeat-policy-notice", file: "src/host/routine-authority.ts", from: "changed.length ?", to: "true ?", witness: "a routine's runs keep their cursor", test: "src/host/routine-session.test.ts" },
  { name: "reinject-previous-report", file: "src/host/routine-session.ts", from: "[policy ${run.authority", to: "${run.said} [policy ${run.authority", witness: "the run record is a few lines", test: "src/host/routine-session.test.ts" },
  { name: "unreviewed-principal", file: "src/agents/bus.ts", from: "import { issuedHere }", to: "import { issuedHere, personRoot as mint }", witness: "every production user admission", test: "src/host/admission-boundary.test.ts" },
  { name: "unreviewed-wake", file: "src/host/job-watch-host.ts", from: 'origin: "host:jobs",', to: '', witness: "every production user admission", test: "src/host/admission-boundary.test.ts" },
  { name: "shared-as-private", file: "src/host/box-authority.ts", from: "residents.length === 1", to: "residents.length >= 1", witness: "a second resident withdraws", test: "src/host/box-authority.test.ts" },
  { name: "write-without-crash-witness", file: "src/agents/inbox.ts", from: "appendLine(this.path, JSON.stringify(record));", to: 'if (false) appendLine(this.path, "never"); appendLine(this.path, JSON.stringify(record));', witness: "every persistent execution writer", test: "src/host/execution-boundaries.sweep.ts" },
  { name: "new-unclassified-writer", file: "src/anything.ts", create: 'import { appendLine as put } from "./host/jsonl.ts"; export function save() { put("state", "{}"); }', witness: "every persistent execution writer", test: "src/host/execution-boundaries.sweep.ts" },
  { name: "ignore-grant-invalidation", file: "src/host/routine-authority.ts", from: "run.hostOutbound, binding.mode, grants]", to: "run.hostOutbound, binding.mode]", witness: "policy inspection returns the offered snapshot", test: "src/host/routine-outcome.test.ts" },
];

function run(root, test) {
  const runner = underOsNetworkDeny(process.execPath, ["--experimental-transform-types", "--import", "./scripts/test-network-guard.mjs",
    "--test", "--test-reporter=tap", "--test-timeout=45000", test]);
  const result = spawnSync(runner.command, runner.args,
  { cwd: root, env: { ...hermeticEnv(), AGENTBOX_TEST_OS_NET: runner.osNet }, encoding: "utf8", timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  return { ...result, output: `${result.stdout ?? ""}\n${result.stderr ?? ""}` };
}

for (const test of new Set(mutants.map(m => m.test))) {
  const baseline = run(source, test);
  const passed = baseline.output.split("\n").filter(line => line.startsWith("ok "));
  const missing = mutants.filter(m => m.test === test && !passed.some(line => line.includes(m.witness) && !/# (SKIP|TODO)/i.test(line)));
  if (missing.length) throw new Error("Missing baseline witnesses: " + missing.map(m => m.name).join(", "));
  if (baseline.status !== 0 || !/# fail 0\b/.test(baseline.output)) {
    process.stderr.write(baseline.output);
    throw new Error(`Baseline failed: ${test}`);
  }
  console.log(`BASELINE PASS ${test}`);
}
for (const mutant of mutants) {
  const root = mkdtempSync(join(tmpdir(), "ledger-mutant-"));
  try {
    for (const path of ["src", "scripts", "package.json", "tsconfig.json"]) cpSync(join(source, path), join(root, path), { recursive: true });
    symlinkSync(join(source, "node_modules"), join(root, "node_modules"), "dir");
    const path = join(root, mutant.file);
    if (mutant.create) {
      writeFileSync(path, mutant.create, { flag: "wx" });
    } else {
      const text = readFileSync(path, "utf8");
      if (text.split(mutant.from).length - 1 !== (mutant.sites ?? 1)) throw new Error(`Mutation site count changed: ${mutant.name}`);
      writeFileSync(path, text.replaceAll(mutant.from, mutant.to));
    }
    const result = run(root, mutant.test);
    // A loader error, timeout or crash is not proof that an invariant detector worked.
    const failures = result.output.split(/^(?=(?:not )?ok \d+ - )/m).filter(block => block.startsWith("not ok "));
    const witnessed = failures.some(block => block.split("\n")[0].includes(mutant.witness));
    if (result.status !== 1 || !witnessed || failures.some(block => !/code: ['"]ERR_ASSERTION['"]/.test(block)) ||
        !/^# cancelled 0$/m.test(result.output) || !/^# fail [1-9]/m.test(result.output)) {
      process.stderr.write(result.output);
      throw new Error(`Mutant not rejected by an assertion: ${mutant.name}`);
    }
    console.log(`MUTANT REJECTED ${mutant.name}: ${result.output.match(/# fail \d+/)?.[0]}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
}
