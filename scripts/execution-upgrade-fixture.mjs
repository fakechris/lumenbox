/**
 * Generate only from the two frozen release checkouts, under OS network denial, in an
 * empty environment with disposable HOME and AGENTBOX_HOME. Copy this script into
 * <checkout>/scripts, run node --experimental-transform-types scripts/execution-upgrade-fixture.mjs,
 * then copy $HOME/fixture to src/fixtures/execution-<version>. The releases
 * wrote these rows themselves. No live home, agent, provider, integration or Box is used.
 */
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { tmpdir } from "node:os";

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
assert.ok(["0.5.3", "0.5.4"].includes(version));
const rev = ref => execFileSync("git", ["rev-parse", ref + "^{commit}"], { cwd: import.meta.dirname, encoding: "utf8" }).trim();
const commit = rev("HEAD");
assert.equal(commit, rev("v" + version));
execFileSync("git", ["diff", "--quiet", "HEAD", "--", "src"], { cwd: join(import.meta.dirname, "..") });
const home = realpathSync(process.env.AGENTBOX_HOME);
assert.ok(home.startsWith(realpathSync(tmpdir()) + sep) && home === join(realpathSync(process.env.HOME), "home"));
assert.deepEqual(readdirSync(home), []);
assert.equal(process.env.AGENTBOX_TEST, "1");
const { AgentRegistry } = await import("../src/agents/registry.ts");
const { Orchestrator } = await import("../src/host/orchestrator.ts");
const { Scheduler, parseSchedule } = await import("../src/host/schedule.ts");
const registry = new AgentRegistry(join(home, "agents"));
const agentId = registry.create({ name: "Ada", boxId: registry.box.id }).id;
const { Inbox } = await import("../src/agents/inbox.ts");
const inbox = new Inbox(join(home, "inbox.jsonl"));
const orch = new Orchestrator({ inbox, registry, useBox: false, mcp: null, hooks: null, extensions: null });
const parsed = parseSchedule("@every 30m");
assert.ok(parsed.schedule);
const scheduler = new Scheduler({
  due: async () => [{ slug: "watch", name: "Watch", path: "/watch", schedule: parsed.schedule }],
  defaultAgent: () => agentId, run: () => new Promise(() => {}),
});
await scheduler.tick();
const parent = "routine/watch";
const workId = scheduler.liveRunIn(parent).id;
const { EventIntake } = await import("../src/host/event-intake.ts");
const intake = new EventIntake({ path: join(home, "events.jsonl") });
intake.take({ source: "routine", agentId, conversation: parent, subject: "Check the report", routine: { slug: "watch", name: "Watch" } }, new Promise(() => {}));
orch.turns.begin({ id: "parent-turn", agentId, conversation: parent, about: "Check the report", workId });
orch.steps.pending("parent-turn", "attempt", "write_file");
const fork = { agentId, parent, child: "fork/watch-child", brief: "Review the report" };
const id = orch.pendingWork.prepare({ ...fork, workId, turnId: "parent-turn", data: { background: true } });
const seq = orch.bus.sendFromUser(agentId, fork.brief, { origin: "host:fork", conversation: fork.child });
orch.pendingWork.admitted(id, seq);
inbox.start([seq]);
orch.pendingWork.forks.spawned({ ...fork, id });
orch.pendingWork.forks.started(agentId, fork.child);
orch.turns.begin({ id: "child-turn", agentId, conversation: fork.child, about: fork.brief, workId });
orch.jobWatch.watch({ agentId, conversation: parent, jobId: "job-report", command: "make report", onEnd: "wake" });
orch.bus.sendFromUser(agentId, "Read the report", { origin: "host:jobs", synthetic: true, conversation: parent, messageId: "old-receipt" });
orch.bus.sendFromUser(agentId, "Save the report", { principalId: "alice", messageId: "human-request" });
// The old inbox writer also accepted records with no root. An unverified envelope
// must never acquire the standing permissions of the nearby person.
inbox.admit(agentId, {
  id: "unverified", text: "Save the report", principalId: "alice", fromId: "user", fromName: "user", priority: false, receivedAt: new Date().toISOString(),
});
const out = join(process.env.HOME, "fixture"), sha256 = {};
for (const path of ["agents/box.json", "agents/boxes.json", `agents/${agentId}/profile.json`, "events.jsonl",
  "fork-events.jsonl", "inbox.jsonl", "pending-work.jsonl", "schedules.jsonl", "tasks.jsonl", "turn-steps.jsonl", "turns.jsonl"]) {
  const file = join(home, path), dest = join(out, "home", path);
  const data = readFileSync(file);
  assert.ok(!/token|password|api[_-]?key|authorization|bearer |private[_ ]key|\/Users\/|\/private\/|\/tmp\/|BEGIN [A-Z]+|secret|https?:\/\//i.test(data.toString()), "unexpected sensitive data in " + path);
  sha256[path] = createHash("sha256").update(data).digest("hex");
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(file, dest);
}
writeFileSync(join(out, "manifest.json"), JSON.stringify({ version, commit, generator: "scripts/execution-upgrade-fixture.mjs", sha256 }, null, 2) + "\n");
process.exit(0);
