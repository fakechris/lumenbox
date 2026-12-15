import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentBus } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { expireKeptWorktrees, KEPT_WORKTREE_MS, settleChildWorktree } from "./fork-tool.ts";
import { ForkEvents } from "./fork-events.ts";
import { PendingWork } from "./pending-work.ts";
import type { ProviderProfile } from "./provider.ts";
import { buildTools, dispatchTool, type ToolContext } from "./tools.ts";
import { exploreAllows, declaredTools, sideEffectOf } from "./side-effects.ts";
import { runTurn } from "./turn.ts";
import { UsageLog } from "./usage.ts";
import {
  provisionForkWorktree,
  resolveChildToolPath,
  resolveForkRuntime,
  settleForkWorktree,
  summariseForkUsage,
} from "./worktree-isolation.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { TestBus } from "../agents/testing/bus.ts";

useTempDirCleanup();

const execFileAsync = promisify(execFile);

/** Real local shell adapter matching `BoxClient["exec"]` for real git worktree integration tests. */
function localBoxAdapter(workRoot: string): Pick<BoxClient, "exec" | "readFile" | "writeFile" | "listDir"> {
  return {
    async exec(command: string) {
      try {
        const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", command], { cwd: workRoot });
        return { exit_code: 0, stdout, stderr, timed_out: false };
      } catch (error) {
        const err = error as { code?: number; stdout?: string; stderr?: string };
        return {
          exit_code: typeof err.code === "number" ? err.code : 1,
          stdout: err.stdout ?? "",
          stderr: err.stderr ?? String(error),
          timed_out: false,
        };
      }
    },
    async readFile(path: string) {
      const content = readFileSync(path, "utf8");
      return { path, content, size: Buffer.byteLength(content), total_lines: content.split("\n").length, truncated: false };
    },
    async writeFile(path: string, content: string) {
      writeFileSync(path, content, "utf8");
      return { path, bytes_written: Buffer.byteLength(content) };
    },
    async listDir(path: string) {
      return { path, entries: [] };
    },
  };
}

async function initTempRepo(root: string): Promise<string> {
  const repo = join(root, "repo");
  const sh = localBoxAdapter(root);
  await sh.exec(
    `mkdir -p "${repo}" && cd "${repo}" && git init -q -b main && ` +
      `git config user.email "test@example.com" && git config user.name "Test" && ` +
      `printf "base\n" > app.txt && git add app.txt && git commit -q -m "init" && ` +
      `git checkout -q -b feat/pr-15-needs-you && printf "pr15\n" > pr15.txt && ` +
      `git add pr15.txt && git commit -q -m "wip pr15" && git checkout -q main`
  );
  return repo;
}

test("provisionForkWorktree isolates 2 concurrent execute forks, reports in-flight occupancy, and never deletes dirty or unmerged worktrees (INV-2605)", async () => {
  const root = tempDir("inv2605-wt-");
  try {
    const repo = await initTempRepo(root);
    const box = localBoxAdapter(root);

    // Fork 1 provisioned against repo sees unmerged branch feat/pr-15-needs-you
    const p1 = await provisionForkWorktree(box, {
      cwd: repo,
      forkId: "pw-fork-1",
      boxWorkDir: root,
      mode: "execute",
    });
    assert.ok(p1.worktree, "fork 1 gets an isolated worktree");
    assert.equal(p1.worktree.branch, "worker/pw-fork-1");
    assert.equal(p1.worktree.path, join(root, ".worktrees", "pw-fork-1"));
    assert.ok(existsSync(p1.worktree.path));
    assert.match(p1.occupancyNotice ?? "", /feat\/pr-15-needs-you/);

    // Fork 2 sees BOTH feat/pr-15-needs-you AND fork 1's active worktree/branch
    const p2 = await provisionForkWorktree(box, {
      cwd: repo,
      forkId: "pw-fork-2",
      boxWorkDir: root,
      mode: "execute",
      siblingForks: [{ id: "pw-fork-1", title: "Fix iOS flow", branch: p1.worktree.branch, cwd: p1.worktree.path }],
    });
    assert.ok(p2.worktree, "fork 2 gets its own isolated worktree");
    assert.equal(p2.worktree.branch, "worker/pw-fork-2");
    assert.notEqual(p2.worktree.path, p1.worktree.path);
    assert.match(p2.occupancyNotice ?? "", /feat\/pr-15-needs-you/);
    assert.match(p2.occupancyNotice ?? "", /worker\/pw-fork-1/);

    // Concurrent writes to the same file in both worktrees do not collide or touch main checkout
    writeFileSync(join(p1.worktree.path, "app.txt"), "fork-1-edit\n", "utf8");
    writeFileSync(join(p2.worktree.path, "app.txt"), "fork-2-edit\n", "utf8");
    assert.equal(readFileSync(join(repo, "app.txt"), "utf8"), "base\n");
    assert.equal(readFileSync(join(p1.worktree.path, "app.txt"), "utf8"), "fork-1-edit\n");
    assert.equal(readFileSync(join(p2.worktree.path, "app.txt"), "utf8"), "fork-2-edit\n");

    // Fork 1 has uncommitted tracked edits -> NEVER auto-deleted
    const land1 = await settleForkWorktree(box, p1.worktree);
    assert.equal(land1.cleaned, false);
    assert.equal(land1.state.kind, "repo");
    if (land1.state.kind === "repo") assert.equal(land1.state.modified, 1);
    assert.match(land1.keptReason ?? "", /dirty working tree/);
    assert.ok(existsSync(p1.worktree.path), "dirty worktree must remain on disk");

    // Fork 2 commits its edit (unmerged unique commit) -> NEVER auto-deleted
    await box.exec(`cd "${p2.worktree.path}" && git add app.txt && git commit -q -m "fork 2 change"`);
    const land2 = await settleForkWorktree(box, p2.worktree);
    assert.equal(land2.cleaned, false);
    assert.equal(land2.uniqueCommits, 1);
    assert.match(land2.keptReason ?? "", /1 unmerged commit/);
    assert.ok(existsSync(p2.worktree.path), "unmerged worktree must remain on disk");

    // Fork 3 is clean with 0 commits: kept when keepOnUnfinished=true, removed when done
    const p3 = await provisionForkWorktree(box, { cwd: repo, forkId: "pw-fork-3", boxWorkDir: root, mode: "execute" });
    assert.ok(p3.worktree);
    const paused = await settleForkWorktree(box, p3.worktree, { keepOnUnfinished: true });
    assert.equal(paused.cleaned, false);
    assert.match(paused.keptReason ?? "", /retained for resume/);
    assert.ok(existsSync(p3.worktree.path));

    const clean = await settleForkWorktree(box, p3.worktree);
    assert.equal(clean.cleaned, true);
    assert.equal(existsSync(p3.worktree.path), false, "clean unused worktree is removed");

    // Explicit discard removes dirty worktree safely
    const discarded = await settleForkWorktree(box, p1.worktree, { forceDiscard: true });
    assert.equal(discarded.cleaned, true);
    assert.equal(existsSync(p1.worktree.path), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("worktree removal failures are reported without dropping the disposable worktree", async () => {
  const root = tempDir("inv2612-cleanup-refusal-");
  try {
    const repo = await initTempRepo(root);
    const adapter = localBoxAdapter(root);
    const provisioned = await provisionForkWorktree(adapter, {
      cwd: repo,
      forkId: "pw-cleanup-refusal",
      boxWorkDir: root,
      mode: "execute",
    });
    assert.ok(provisioned.worktree);
    const commands: string[] = [];
    const refusingBox = {
      async exec(command: string) {
        commands.push(command);
        if (command.includes(" worktree remove ")) {
          return { exit_code: 1, stdout: "", stderr: "worktree removal refused", timed_out: false };
        }
        return adapter.exec(command);
      },
    } as Pick<BoxClient, "exec">;

    const landing = await settleForkWorktree(refusingBox, provisioned.worktree);
    assert.equal(landing.cleaned, false);
    assert.match(landing.keptReason ?? "", /worktree removal refused/);
    assert.ok(existsSync(provisioned.worktree.path));
    assert.ok(commands.some(command => command.includes(" worktree remove ")));
    assert.equal(commands.some(command => command.includes(" branch -d ")), false, "a failed removal does not delete its branch");

    const branchWorktree = await provisionForkWorktree(adapter, {
      cwd: repo,
      forkId: "pw-branch-cleanup-refusal",
      boxWorkDir: root,
      mode: "execute",
    });
    assert.ok(branchWorktree.worktree);
    const branchRefusingBox = {
      async exec(command: string) {
        if (command.includes(" branch -d ")) {
          return { exit_code: 1, stdout: "", stderr: "branch cleanup refused", timed_out: false };
        }
        return adapter.exec(command);
      },
    } as Pick<BoxClient, "exec">;
    const branchLanding = await settleForkWorktree(branchRefusingBox, branchWorktree.worktree);
    assert.equal(branchLanding.cleaned, true, "the worktree removal succeeded");
    assert.match(branchLanding.cleanupWarning ?? "", /was not removed: branch cleanup refused/);
    assert.equal(existsSync(branchWorktree.worktree.path), false);
    const branchCheck = await adapter.exec(`git -C "${repo}" branch --list "${branchWorktree.worktree.branch}"`);
    assert.match(branchCheck.stdout, new RegExp(branchWorktree.worktree.branch));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a reloaded paused fork restores worktree metadata and applies the same preservation rules", async () => {
  const root = tempDir("inv2612-reloaded-fork-");
  try {
    const repo = await initTempRepo(root);
    const adapter = localBoxAdapter(root);
    const dirty = await provisionForkWorktree(adapter, {
      cwd: repo,
      forkId: "pw-reloaded-dirty",
      boxWorkDir: root,
      mode: "execute",
    });
    const clean = await provisionForkWorktree(adapter, {
      cwd: repo,
      forkId: "pw-reloaded-clean",
      boxWorkDir: root,
      mode: "execute",
    });
    assert.ok(dirty.worktree);
    assert.ok(clean.worktree);
    const committed = await adapter.exec(`cd "${dirty.worktree.path}" && printf "saved\n" >> app.txt && git add app.txt && git commit -q -m "saved worker change"`);
    assert.equal(committed.exit_code, 0);

    const eventsPath = join(root, "fork-events.jsonl");
    const persisted = new ForkEvents(eventsPath);
    for (const [id, worktree] of [["pw-reloaded-dirty", dirty.worktree], ["pw-reloaded-clean", clean.worktree]] as const) {
      const child = `fork/main-${id}`;
      persisted.spawned({
        id,
        agentId: "agent-1",
        parent: "main",
        child,
        brief: "resume validation",
        mode: "execute",
        cwd: repo,
        worktreePath: worktree.path,
        worktreeBranch: worktree.branch,
        worktreeRepoRoot: worktree.repoRoot,
        worktreeBaseRef: worktree.baseRef,
      });
      persisted.reported(id, "partial", "paused before completion");
      persisted.resumed("agent-1", child, "parent resumed the same fork");
    }

    const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
    const reloadedForks = new ForkEvents(eventsPath);
    pendingWork.forks = reloadedForks;
    const restored = reloadedForks.get("pw-reloaded-dirty")!;
    assert.equal(restored.worktreeRepoRoot, dirty.worktree.repoRoot);
    assert.equal(restored.worktreeBaseRef, dirty.worktree.baseRef);

    const dirtyResult = await settleChildWorktree({ box: adapter as unknown as BoxClient, pendingWork }, "pw-reloaded-dirty", "done");
    const cleanResult = await settleChildWorktree({ box: adapter as unknown as BoxClient, pendingWork }, "pw-reloaded-clean", "done");
    reloadedForks.reported("pw-reloaded-dirty", "done", undefined, new Date(), dirtyResult);
    reloadedForks.reported("pw-reloaded-clean", "done", undefined, new Date(), cleanResult);
    assert.equal(reloadedForks.get("pw-reloaded-dirty")?.status, "done");
    // The record may shorten the path, which is as long as this machine's temp directory; what was found and whether it was cleaned is kept whole.
    const found = (status: string | undefined) => status?.slice(status.indexOf(" — "));
    assert.ok(reloadedForks.get("pw-reloaded-dirty")?.worktreeStatus?.endsWith(found(dirtyResult)!), "the record says why the dirty worktree was kept");
    assert.ok(reloadedForks.get("pw-reloaded-clean")?.worktreeStatus?.endsWith(found(cleanResult)!), "and that the clean one was removed");
    assert.match(dirtyResult ?? "", /not cleaned: 1 unmerged commit/);
    assert.ok(existsSync(dirty.worktree.path), "unmerged work remains after reloading fork state");
    assert.match(readFileSync(join(dirty.worktree.path, "app.txt"), "utf8"), /saved/);
    assert.match(cleanResult ?? "", /cleaned/);
    assert.equal(existsSync(clean.worktree.path), false, "a clean worktree is reclaimed after reloading fork state");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a kept worktree nobody came back for: an empty one is removed and its fork closed, one holding work stays and its parent is told once (INV-2644)", async () => {
  const root = tempDir("inv2644-kept-");
  try {
    const repo = await initTempRepo(root);
    const adapter = localBoxAdapter(root);
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada" });
    const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
    const forks = new ForkEvents(join(root, "fork-events.jsonl"));
    pendingWork.forks = forks;
    const told: string[] = [];
    const bus = new TestBus(registry, async (_id, inbound) => { told.push(...inbound.map(message => message.text)); });
    const context = { agent, bus, pendingWork, box: adapter as unknown as BoxClient };

    const longAgo = new Date(Date.now() - KEPT_WORKTREE_MS - 60_000);
    const stopped = async (id: string, when: Date) => {
      const { worktree } = await provisionForkWorktree(adapter, { cwd: repo, forkId: id, boxWorkDir: root, mode: "execute" });
      assert.ok(worktree);
      forks.spawned({
        id, agentId: agent.id, parent: "main", child: `fork/main-${id}`, brief: `piece ${id}`, mode: "execute", cwd: repo,
        worktreePath: worktree.path, worktreeBranch: worktree.branch, worktreeRepoRoot: worktree.repoRoot, worktreeBaseRef: worktree.baseRef,
      }, when);
      forks.reported(id, "blocked", "expired: stop unconfirmed in a document", when);
      return worktree;
    };
    const empty = await stopped("pw-kept-empty", longAgo);
    const holding = await stopped("pw-kept-work", longAgo);
    const uncertain = await stopped("pw-uncertain", longAgo);
    forks.reported("pw-uncertain", "stuck", "translated status", longAgo);
    const recent = await stopped("pw-kept-recent", new Date());
    writeFileSync(join(holding.path, "notes.txt"), "half a fix\n", "utf8");

    assert.deepEqual(await expireKeptWorktrees(context), { removed: ["pw-kept-empty"], kept: ["pw-kept-work"] });
    assert.equal(existsSync(empty.path), false, "nothing was in it: removed");
    assert.equal(forks.get("pw-kept-empty")?.status, "cancelled", "and its fork is closed, so a steer cannot start it in a worktree that is gone");
    assert.equal(existsSync(join(holding.path, "notes.txt")), true, "work that is nowhere else is never removed");
    assert.equal(forks.get("pw-kept-work")?.status, "stuck", "it can still be steered on");
    assert.equal(forks.get("pw-kept-work")?.handoff?.detail, "expired: stop unconfirmed in a document");
    assert.equal(forks.get("pw-kept-work")?.steps.at(-1)?.event, "fork.retained");
    assert.equal(existsSync(uncertain.path), true);
    assert.equal(existsSync(recent.path), true, "one still inside its keeping period is left alone");
    assert.equal(forks.get("pw-kept-recent")?.status, "stuck");
    await bus.idle();
    assert.equal(told.length, 1, "the parent conversation is told of the one that holds work");
    assert.match(told[0]!, /\[fork pw-kept-work\].*still holds work that is nowhere else.*not cleaned up for you/s);

    // Looked at again — the next spawn, the next start: nothing more is removed and nothing is said twice.
    pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    assert.deepEqual(await expireKeptWorktrees(context, Date.now() + KEPT_WORKTREE_MS * 2), { removed: ["pw-kept-recent"], kept: [] });
    await bus.idle();
    assert.equal(told.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("blocked and partial forks resume across processes in the same cwd and preserve unmerged work", async () => {
  for (const pausedStatus of ["blocked", "partial"] as const) {
    const root = tempDir(`inv2612-restart-${pausedStatus}-`);
    try {
      const repo = await initTempRepo(root);
      const registry = new AgentRegistry(join(root, "agents"));
      const agent = registry.create({ name: "Ada", title: "Product Engineer" });
      const eventsPath = join(root, "fork-events.jsonl");
      const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
      pendingWork.forks = new ForkEvents(eventsPath);
      const usage = new UsageLog(join(root, "usage.jsonl"));
      const box = localBoxAdapter(root) as unknown as BoxClient;
      const provider: ProviderProfile = {
        label: "Anthropic",
        model: "claude-sonnet-4-6",
        keyEnv: "ANTHROPIC_API_KEY",
        auth: "x-api-key",
        contextWindow: 200_000,
        maxTokens: 16_000,
        vision: true,
        promptCaching: false,
        effort: false,
        adaptiveThinking: false,
      };
      const historyMarker = `INV2612_FIRST_TURN_${pausedStatus.toUpperCase()}`;
      const cwdMarker = `INV2612_RESUME_CWD_${pausedStatus.toUpperCase()}`;
      const parentWakes: string[] = [];
      const pauseClient = streamClient(async req => ({
        id: "msg_pause",
        type: "message",
        role: "assistant",
        model: req.model,
        stop_reason: "end_turn",
        content: [{
          type: "text",
          text: `Persist this turn: ${historyMarker}\nHANDOFF: {"status":"${pausedStatus}","reason":"waiting for parent steer"}`,
        }],
        usage: { input_tokens: 120, output_tokens: 30 },
      }));
      const bus = new TestBus(registry, async (id, inbound, signal, conversation) => {
        if (conversation === "main") {
          parentWakes.push(inbound.map(message => message.text).join("\n"));
          return;
        }
        await runTurn(id, inbound, signal, {
          client: pauseClient,
          provider,
          registry,
          bus,
          box,
          boxWorkDir: root,
          pendingWork,
          usage,
          resolution: undefined,
          conversation,
        });
      });
      const parentCtx: ToolContext = {
        agent,
        registry,
        bus,
        box,
        boxWorkDir: root,
        pendingWork,
        conversation: "main",
      };
      const spawned = await dispatchTool("Fork", {
        background: true,
        briefs: [{ title: `Resume ${pausedStatus}`, scope: "Read the resume marker", mode: "execute", cwd: repo }],
      }, parentCtx);
      assert.equal(spawned.isError, undefined);

      const pauseDeadline = Date.now() + 5_000;
      while (parentWakes.length === 0 && Date.now() < pauseDeadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(parentWakes.length, 1, `${pausedStatus} fork reported its pause`);
      assert.match(parentWakes[0]!, new RegExp(`This fork paused \\(${pausedStatus}\\)`));

      const fork = pendingWork.forks!.children(agent.id)[0]!;
      assert.ok(fork.child.startsWith("fork/"));
      assert.ok(fork.worktreePath && existsSync(fork.worktreePath), "paused worktree remains on disk");
      assert.ok(JSON.stringify(registry.readTranscript(agent.id, fork.child)).includes(historyMarker));
      const markerPath = join(fork.worktreePath!, "resume-marker.txt");
      writeFileSync(markerPath, `${cwdMarker}\n`, "utf8");
      const committed = await box.exec(`git -C "${fork.worktreePath}" add resume-marker.txt && git -C "${fork.worktreePath}" commit -q -m "preserve resumed marker"`);
      assert.equal(committed.exit_code, 0);

      const childScript = [
        'import { readFileSync } from "node:fs";',
        'import { join } from "node:path";',
        'import { execFile } from "node:child_process";',
        'import { promisify } from "node:util";',
        'import { TestBus } from "./src/agents/testing/bus.ts";',
        'import { AgentRegistry } from "./src/agents/registry.ts";',
        'import { ForkEvents } from "./src/host/fork-events.ts";',
        'import { PendingWork } from "./src/host/pending-work.ts";',
        'import { dispatchTool } from "./src/host/tools.ts";',
        'import { runTurn } from "./src/host/turn.ts";',
        'import { UsageLog } from "./src/host/usage.ts";',
        'const root = process.env.INV_ROOT;',
        'const agentId = process.env.INV_AGENT_ID;',
        'const forkId = process.env.INV_FORK_ID;',
        'const expectedChild = process.env.INV_CHILD;',
        'const eventsPath = process.env.INV_EVENTS_PATH;',
        'const marker = process.env.INV_CWD_MARKER;',
        'const historyMarker = process.env.INV_HISTORY_MARKER;',
        'const expectedWorktree = process.env.INV_WORKTREE;',
        'const execFileAsync = promisify(execFile);',
        'const registry = new AgentRegistry(join(root, "agents"));',
        'const agent = registry.tryGet(agentId);',
        'if (!agent) throw new Error("persisted parent agent was not restored");',
        'const forks = new ForkEvents(eventsPath);',
        'const persisted = forks.get(forkId);',
        'if (!persisted || persisted.child !== expectedChild) throw new Error("fork conversation did not reload");',
        'if (!persisted.worktreePath || persisted.worktreePath !== expectedWorktree) throw new Error("worktree cwd did not reload");',
        'if (!JSON.stringify(registry.readTranscript(agentId, expectedChild)).includes(historyMarker)) throw new Error("original child transcript did not reload");',
        'const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));',
        'pendingWork.forks = forks;',
        'const usage = new UsageLog(join(root, "usage.jsonl"));',
        'let readPath = "";',
        'let turnConversation = "";',
        'let sawHistory = false;',
        'let sawMarker = false;',
        'let calls = 0;',
        'const box = {',
        '  async exec(command) {',
        '    try { const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", command], { cwd: root }); return { exit_code: 0, stdout, stderr, timed_out: false };',
        '    } catch (error) { const err = error; return { exit_code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? String(error), timed_out: false }; }',
        '  },',
        '  async readFile(path) { readPath = path; const content = readFileSync(path, "utf8"); return { path, content, size: Buffer.byteLength(content), total_lines: content.split("\\n").length, truncated: false }; },',
        '};',
        'const provider = {',
        '  label: "Anthropic", model: "claude-sonnet-4-6", keyEnv: "ANTHROPIC_API_KEY", auth: "x-api-key",',
        '  contextWindow: 200000, maxTokens: 16000, vision: true, promptCaching: false, effort: false, adaptiveThinking: false,',
        '};',
        'const client = { messages: { stream(req) {',
        '  calls += 1;',
        '  const serialized = JSON.stringify(req.messages);',
        '  if (!serialized.includes(historyMarker)) throw new Error("resumed request lost first-turn history");',
        '  sawHistory = true;',
        '  const hasMarker = serialized.includes(marker);',
        '  if (!hasMarker && calls > 1) throw new Error("relative marker was not read from the restored default cwd");',
        '  const handoffText = "Marker verified." + "\\nHANDOFF: " + JSON.stringify({ status: "done" });',
        '  const response = hasMarker',
        '    ? { id: "msg_done", type: "message", role: "assistant", model: req.model, stop_reason: "end_turn", content: [{ type: "text", text: handoffText }], usage: { input_tokens: 130, output_tokens: 35 } }',
        '    : {',
        '      id: "msg_read", type: "message", role: "assistant", model: req.model, stop_reason: "tool_use",',
        '      content: [{ type: "tool_use", id: "toolu_marker", name: "read_file", input: { path: "resume-marker.txt" } }],',
        '      usage: { input_tokens: 130, output_tokens: 35 },',
        '    };',
        '  if (hasMarker) sawMarker = true;',
        '  return { async *[Symbol.asyncIterator]() {}, finalMessage: async () => response, on() { return this; } };',
        '} } };',
        'const bus = new TestBus(registry, async (id, inbound, signal, conversation) => {',
        '  if (conversation === "main") return;',
        '  turnConversation = conversation;',
        '  await runTurn(id, inbound, signal, { client, provider, registry, bus, box, boxWorkDir: root, pendingWork, usage, resolution: undefined, conversation });',
        '});',
        'const result = await dispatchTool("Fork", { action: "steer", fork_id: forkId, message: "Continue with the saved marker in the same worktree." }, { agent, registry, bus, box, boxWorkDir: root, pendingWork, conversation: "main" });',
        'if (result.isError) throw new Error(result.text);',
        'const deadline = Date.now() + 12000;',
        'while (forks.get(forkId)?.status !== "done" && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));',
        'const completed = forks.get(forkId);',
        'if (completed?.status !== "done") throw new Error("resumed fork did not complete: " + JSON.stringify(completed));',
        'if (turnConversation !== expectedChild || !sawHistory || !sawMarker) throw new Error("resume did not use the same child conversation and its history");',
        'if (readPath !== join(expectedWorktree, "resume-marker.txt")) throw new Error("default cwd was not restored: " + readPath);',
        'if (!JSON.stringify(registry.readTranscript(agentId, expectedChild)).includes(marker)) throw new Error("resume result was not appended to the original transcript");',
        'console.log(JSON.stringify({ status: completed.status, child: completed.child, worktreePath: completed.worktreePath, worktreeStatus: completed.worktreeStatus, readPath, sawHistory, sawMarker }));',
      ].join("\n");
      let childOutput: { stdout: string; stderr: string };
      try {
        childOutput = await execFileAsync(process.execPath, ["--experimental-transform-types", "--input-type=module", "-e", childScript], {
          cwd: process.cwd(),
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: root,
            AGENTBOX_HOME: join(root, ".agentbox"),
            TMPDIR: tmpdir(),
            INV_ROOT: root,
            INV_AGENT_ID: agent.id,
            INV_FORK_ID: fork.id,
            INV_CHILD: fork.child,
            INV_EVENTS_PATH: eventsPath,
            INV_CWD_MARKER: cwdMarker,
            INV_HISTORY_MARKER: historyMarker,
            INV_WORKTREE: fork.worktreePath!,
          },
          timeout: 30_000,
          maxBuffer: 2 * 1024 * 1024,
        });
      } catch (error) {
        const childError = error as { stdout?: string; stderr?: string; message?: string };
        throw new Error(`restarted fork process failed: ${childError.stderr ?? ""}\n${childError.stdout ?? ""}\n${childError.message ?? String(error)}`);
      }
      const result = JSON.parse(childOutput.stdout.trim()) as { child: string; worktreePath: string; worktreeStatus: string; readPath: string; sawHistory: boolean; sawMarker: boolean };
      assert.equal(result.child, fork.child, "resume stayed in the original child conversation");
      assert.equal(result.worktreePath, fork.worktreePath);
      assert.equal(result.readPath, markerPath, "relative read_file used the restored default cwd");
      assert.equal(result.sawHistory, true, "the restarted turn loaded the original transcript");
      assert.equal(result.sawMarker, true, "the restarted turn read the worktree marker");
      assert.match(result.worktreeStatus, /not cleaned: 1 unmerged commit/);
      assert.equal(existsSync(fork.worktreePath!), true, "unmerged worktree remains after cross-process completion");
      assert.equal(readFileSync(markerPath, "utf8"), `${cwdMarker}\n`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("explore mode strips mutating tools, routes to lightweight model with clean fallback, and attributes usage per fork (INV-2605)", () => {
  const exploreTools = buildTools(true, true, undefined, false, false, false, false, true, ["github"], "explore");
  const exploreNames = new Set(exploreTools.map(t => t.name));
  assert.equal(exploreNames.has("write_file"), false);
  assert.equal(exploreNames.has("edit_file"), false);
  assert.equal(exploreNames.has("FeishuWrite"), false);
  assert.equal(exploreNames.has("DingTalkWrite"), false);
  assert.equal(exploreNames.has("read_file"), true);
  assert.equal(exploreNames.has("list_dir"), true);
  assert.equal(exploreNames.has("bash"), false);

  for (const name of exploreNames) assert.ok(exploreAllows(name), name);
  for (const name of declaredTools()) {
    if (sideEffectOf(name).tier !== "observe") assert.ok(!exploreAllows(name), name);
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.ok(!exploreAllows("connector_request", { method }));
    assert.ok(!exploreAllows("PoppyRequest", { method }));
  }
  assert.ok(exploreAllows("connector_request", { method: "GET" }));
  assert.equal(resolveChildToolPath("src/a.ts", "/work/.worktrees/pw-1"), "/work/.worktrees/pw-1/src/a.ts");
  assert.equal(resolveChildToolPath("/abs/a.ts", "/work/.worktrees/pw-1"), "/abs/a.ts");

  const fakeClient = {} as Anthropic;
  const anthropicPrimary: ProviderProfile = {
    label: "Anthropic",
    model: "claude-sonnet-4-6",
    keyEnv: "ANTHROPIC_API_KEY",
    auth: "x-api-key",
    contextWindow: 200_000,
    maxTokens: 16_000,
    vision: true,
    promptCaching: true,
    effort: true,
    adaptiveThinking: true,
  };
  const routedExplore = resolveForkRuntime("explore", anthropicPrimary, fakeClient);
  assert.equal(routedExplore.routed, true);
  assert.equal(routedExplore.provider?.model, "claude-haiku-4-5");

  const routedExecute = resolveForkRuntime("execute", anthropicPrimary, fakeClient);
  assert.equal(routedExecute.routed, false);
  assert.equal(routedExecute.provider?.model, "claude-sonnet-4-6");

  const minimaxPrimary: ProviderProfile = { ...anthropicPrimary, label: "MiniMax", model: "MiniMax-M2.5" };
  const fallbackExplore = resolveForkRuntime("explore", minimaxPrimary, fakeClient);
  assert.equal(fallbackExplore.routed, false);
  assert.equal(fallbackExplore.provider?.model, "MiniMax-M2.5");

  const byFork = summariseForkUsage([
    {
      seq: 1, at: "2026-12-02T00:00:00Z", agentId: "a1", agentName: "Ada",
      forkId: "pw-1", forkMode: "explore", provider: "Anthropic", model: "claude-haiku-4-5",
      round: 0, inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 0,
    },
    {
      seq: 2, at: "2026-12-02T00:00:05Z", agentId: "a1", agentName: "Ada",
      forkId: "pw-1", forkMode: "explore", provider: "Anthropic", model: "claude-haiku-4-5",
      round: 1, inputTokens: 80, outputTokens: 30, cacheReadTokens: 10, cacheWriteTokens: 0,
    },
    {
      seq: 3, at: "2026-12-02T00:00:10Z", agentId: "a1", agentName: "Ada",
      forkId: "pw-2", forkMode: "execute", provider: "Anthropic", model: "claude-sonnet-4-6",
      round: 0, inputTokens: 500, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0,
    },
  ]);
  assert.equal(byFork.length, 2);
  assert.equal(byFork[0]?.forkId, "pw-1");
  assert.equal(byFork[0]?.calls, 2);
  assert.equal(byFork[0]?.totalTokens, 280);
  assert.equal(byFork[1]?.forkMode, "execute");
  assert.equal(byFork[1]?.totalTokens, 700);
});

function streamClient(handler: (req: { model: string; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: unknown }> }) => Promise<unknown>): Anthropic {
  return {
    messages: {
      stream(req: { model: string; tools?: Array<{ name: string }>; messages: Array<{ role: string; content: unknown }> }) {
        const promise = handler(req);
        return {
          async *[Symbol.asyncIterator]() {},
          finalMessage: () => promise,
          on() { return this; },
        };
      },
    },
  } as unknown as Anthropic;
}

test("blocked fork wakes parent with self-decision guidance and resumes the same session & worktree via Fork steer (INV-2605)", async () => {
  const root = tempDir("inv2605-resume-");
  try {
    const repo = await initTempRepo(root);
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada", title: "Product Engineer" });
    const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
    pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const usage = new UsageLog(join(root, "usage.jsonl"));
    const box = localBoxAdapter(root) as unknown as BoxClient;
    const provider: ProviderProfile = {
      label: "Anthropic",
      model: "claude-sonnet-4-6",
      keyEnv: "ANTHROPIC_API_KEY",
      auth: "x-api-key",
      contextWindow: 200_000,
      maxTokens: 16_000,
      vision: true,
      promptCaching: false,
      effort: false,
      adaptiveThinking: false,
    };

    const seenModels: string[] = [];
    const seenChildPrompts: string[] = [];
    let childTurn = 0;
    const fakeClient = streamClient(async req => {
      seenModels.push(req.model);
      const lastUser = [...req.messages].reverse().find(m => m.role === "user");
      const text = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
      seenChildPrompts.push(text);
      childTurn += 1;
      if (childTurn === 1) {
        return {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: req.model,
          stop_reason: "end_turn",
          content: [{
            type: "text",
            text: 'Should I use cloud fixture files or connect to local Mac?\nHANDOFF: {"status":"blocked","reason":"Need test fixture policy"}',
          }],
          usage: { input_tokens: 120, output_tokens: 30 },
        };
      }
      return {
        id: "msg_2",
        type: "message",
        role: "assistant",
        model: req.model,
        stop_reason: "end_turn",
        content: [{
          type: "text",
          text: 'Verified with cloud fixture files as instructed.\nHANDOFF: {"status":"done","reason":"Completed UI acceptance with cloud fixtures"}',
        }],
        usage: { input_tokens: 150, output_tokens: 40 },
      };
    });

    const parentWakes: string[] = [];
    const bus = new TestBus(registry, async (id, inbound, signal, conversation) => {
      if (conversation === "main") {
        parentWakes.push(inbound.map(m => m.text).join("\n"));
        return;
      }
      await runTurn(id, inbound, signal, {
        client: fakeClient,
        provider,
        registry,
        bus,
        box,
        boxWorkDir: root,
        pendingWork,
        usage,
        resolution: undefined,
        conversation,
      });
    });

    const parentCtx: ToolContext = {
      agent,
      registry,
      bus,
      box,
      boxWorkDir: root,
      pendingWork,
      conversation: "main",
      forwardedRequest: "Run UI acceptance and keep PR 15 untouched.",
    };

    // 1. Spawn a background execute fork on the real repo
    const spawned = await dispatchTool("Fork", {
      background: true,
      briefs: [{ title: "UI acceptance", scope: "Run UI acceptance tests", mode: "execute", cwd: repo }],
    }, parentCtx);
    assert.equal(spawned.isError, undefined);

    // Wait for child turn 1 (blocked) to wake parent
    const deadline1 = Date.now() + 5000;
    while (parentWakes.length < 1 && Date.now() < deadline1) {
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(parentWakes.length, 1, "parent woke on blocked fork");
    assert.match(parentWakes[0]!, /This fork paused \(blocked\)/);
    assert.match(parentWakes[0]!, /without interrupting the person/);

    const children = pendingWork.forks!.children(agent.id);
    assert.equal(children.length, 1);
    const fork = children[0]!;
    assert.equal(fork.status, "stuck");
    assert.ok(fork.worktreePath && existsSync(fork.worktreePath), "worktree is retained while fork is blocked");

    // 2. Parent decides on its own and steers/resumes the SAME fork session without bothering the user
    const resumed = await dispatchTool("Fork", {
      action: "steer",
      fork_id: fork.id,
      message: "Use cloud fixture files; do not connect local Mac.",
    }, parentCtx);
    assert.equal(resumed.isError, undefined);
    assert.match(resumed.text, /resumed the same fork session/);

    // Wait for child turn 2 (done) to wake parent
    const deadline2 = Date.now() + 5000;
    while (parentWakes.length < 2 && Date.now() < deadline2) {
      await new Promise(r => setTimeout(r, 20));
    }
    assert.equal(parentWakes.length, 2, "parent woke on resumed fork completion");
    assert.match(parentWakes[1]!, /Verified with cloud fixture files/);
    assert.ok(seenChildPrompts.some(p => p.includes("Use cloud fixture files")));

    const updated = pendingWork.forks!.get(fork.id)!;
    assert.equal(updated.status, "done", "resumed fork transitions cleanly from stuck to done");
    assert.equal(existsSync(fork.worktreePath!), false, "clean worktree is reclaimed once resumed fork finishes done");
    assert.equal(seenModels[0], "claude-sonnet-4-6");

    const rows = usage.since(0, 100);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.forkId, fork.id);
    assert.equal(rows[0]?.forkMode, "execute");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("explore fork withholds bash and refuses its use without shell side effects (INV-2612)", async () => {
  const root = tempDir("inv2605-explore-");
  try {
    const repo = await initTempRepo(root);
    const registry = new AgentRegistry(join(root, "agents"));
    const agent = registry.create({ name: "Ada", title: "Product Engineer" });
    const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
    pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
    const usage = new UsageLog(join(root, "usage.jsonl"));
    const adapter = localBoxAdapter(root);
    let emptyShellCalls = 0;
    const box = {
      ...adapter,
      async exec(command: string) {
        if (command === "") emptyShellCalls += 1;
        return adapter.exec(command);
      },
    } as unknown as BoxClient;
    const provider: ProviderProfile = {
      label: "Anthropic",
      model: "claude-sonnet-4-6",
      keyEnv: "ANTHROPIC_API_KEY",
      auth: "x-api-key",
      contextWindow: 200_000,
      maxTokens: 16_000,
      vision: true,
      promptCaching: false,
      effort: false,
      adaptiveThinking: false,
    };

    const seenModels: string[] = [];
    let round = 0;
    const fakeClient = streamClient(async req => {
      seenModels.push(req.model);
      round += 1;
      if (round === 1) {
        const names = new Set((req.tools ?? []).map(t => t.name));
        assert.equal(names.has("bash"), false, "bash is withheld in explore mode");
        assert.equal(names.has("write_file"), false, "write_file is withheld in explore mode");
        assert.equal(names.has("edit_file"), false, "edit_file is withheld in explore mode");
        return {
          id: "msg_exp_1",
          type: "message",
          role: "assistant",
          model: req.model,
          stop_reason: "tool_use",
          content: [{
            type: "tool_use",
            id: "call_bash",
            name: "bash",
            input: {},
          }],
          usage: { input_tokens: 90, output_tokens: 20 },
        };
      }
      return {
        id: "msg_exp_2",
        type: "message",
        role: "assistant",
        model: req.model,
        stop_reason: "end_turn",
        content: [{
          type: "text",
          text: 'Read-only findings ready.\nHANDOFF: {"status":"done","reason":"Explored repo safely"}',
        }],
        usage: { input_tokens: 110, output_tokens: 25 },
      };
    });

    const bus = new TestBus(registry, async (id, inbound, signal, conversation) => {
      await runTurn(id, inbound, signal, {
        client: fakeClient,
        provider,
        registry,
        bus,
        box,
        boxWorkDir: root,
        pendingWork,
        usage,
        resolution: undefined,
        conversation,
      });
    });

    const parentCtx: ToolContext = {
      agent,
      registry,
      bus,
      box,
      boxWorkDir: root,
      pendingWork,
      conversation: "main",
    };

    const out = await dispatchTool("Fork", {
      briefs: [{ title: "Audit repo", scope: "Inspect app.txt", mode: "explore", cwd: repo }],
    }, parentCtx);
    assert.equal(out.isError, undefined);
    assert.equal(readFileSync(join(repo, "app.txt"), "utf8"), "base\n", "repo file untouched by explore fork");
    assert.equal(emptyShellCalls, 0, "a refused shell capability never reaches the box");
    assert.deepEqual(seenModels, ["claude-haiku-4-5", "claude-haiku-4-5"]);

    const fork = pendingWork.forks!.children(agent.id)[0]!;
    assert.equal(fork.mode, "explore");
    assert.equal(fork.model, "claude-haiku-4-5");
    assert.equal(fork.worktreePath, undefined, "explore fork does not allocate a git worktree");
    assert.ok(fork.steps.some(s => s.event === "fork.fenced" && s.detail === "bash"));

    const rows = usage.since(0, 100);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.forkId, fork.id);
    assert.equal(rows[0]?.forkMode, "explore");
    assert.equal(rows[0]?.model, "claude-haiku-4-5");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("explore rejects unproven operations before policy or execution, including gateways", async () => {
  const context = {
    agent: { id: "child" }, conversation: "fork/main-test", forkMode: "explore",
    policy: { check: () => assert.fail("an out-of-scope action reached approval") },
    deferredTools: [{ name: "RunOperation" }, { name: "connector_request" }],
  } as unknown as ToolContext;
  for (const name of ["RunOperation", "unknown", "engine:read_file", "svc__write", "Jobs", "browser_pages", "UseMcpTool", "connector_request"]) {
    const result = await dispatchTool(name, { tool: "svc__write", method: "POST" }, context);
    assert.equal(result.outcome, "refused", name);
  }
  for (const tool of ["RunOperation", "connector_request"]) {
    const result = await dispatchTool("UseMcpTool", { tool, arguments: { method: "POST" } }, context);
    assert.equal(result.outcome, "refused", tool);
  }
});
