import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentBus } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { ForkEvents } from "./fork-events.ts";
import { PendingWork } from "./pending-work.ts";
import type { ProviderProfile } from "./provider.ts";
import { buildTools, dispatchTool, type ToolContext } from "./tools.ts";
import { runTurn } from "./turn.ts";
import { UsageLog } from "./usage.ts";
import {
  isExploreMutatingCall,
  provisionForkWorktree,
  resolveChildToolPath,
  resolveForkRuntime,
  settleForkWorktree,
  summariseForkUsage,
} from "./worktree-isolation.ts";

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
  const root = mkdtempSync(join(tmpdir(), "inv2605-wt-"));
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

test("explore mode strips mutating tools, routes to lightweight model with clean fallback, and attributes usage per fork (INV-2605)", () => {
  const exploreTools = buildTools(true, true, undefined, false, false, false, false, true, ["github"], "explore");
  const exploreNames = new Set(exploreTools.map(t => t.name));
  assert.equal(exploreNames.has("write_file"), false);
  assert.equal(exploreNames.has("edit_file"), false);
  assert.equal(exploreNames.has("FeishuWrite"), false);
  assert.equal(exploreNames.has("DingTalkWrite"), false);
  assert.equal(exploreNames.has("read_file"), true);
  assert.equal(exploreNames.has("list_dir"), true);
  assert.equal(exploreNames.has("bash"), true);

  assert.ok(isExploreMutatingCall("write_file", { path: "a.txt", content: "x" }));
  assert.ok(isExploreMutatingCall("connector_request", { method: "POST", url: "https://api.example.com" }));
  assert.equal(isExploreMutatingCall("connector_request", { method: "GET", url: "https://api.example.com" }), undefined);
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
  const root = mkdtempSync(join(tmpdir(), "inv2605-resume-"));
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
    const bus = new AgentBus(registry, async (id, inbound, signal, conversation) => {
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

test("explore fork routes to lightweight model, fences mutating tool calls, and logs explore usage (INV-2605)", async () => {
  const root = mkdtempSync(join(tmpdir(), "inv2605-explore-"));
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
    let round = 0;
    const fakeClient = streamClient(async req => {
      seenModels.push(req.model);
      round += 1;
      if (round === 1) {
        const names = new Set((req.tools ?? []).map(t => t.name));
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
            id: "call_w1",
            name: "write_file",
            input: { path: "app.txt", content: "illegal" },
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

    const bus = new AgentBus(registry, async (id, inbound, signal, conversation) => {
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
    assert.deepEqual(seenModels, ["claude-haiku-4-5", "claude-haiku-4-5"]);

    const fork = pendingWork.forks!.children(agent.id)[0]!;
    assert.equal(fork.mode, "explore");
    assert.equal(fork.model, "claude-haiku-4-5");
    assert.equal(fork.worktreePath, undefined, "explore fork does not allocate a git worktree");
    assert.ok(fork.steps.some(s => s.event === "fork.fenced" && s.detail === "write_file"));

    const rows = usage.since(0, 100);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.forkId, fork.id);
    assert.equal(rows[0]?.forkMode, "explore");
    assert.equal(rows[0]?.model, "claude-haiku-4-5");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
