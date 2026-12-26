/**
 * INV-3582: a fork worktree carries the parent checkout's uncommitted tracked changes, within
 * safety caps; otherwise it stays at HEAD and says so in the child prompt and the parent handoff.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { InboundMessage } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { TestBus } from "../agents/testing/bus.ts";
import type { BoxClient } from "../box/client.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { ForkEvents } from "./fork-events.ts";
import { PendingWork } from "./pending-work.ts";
import { dispatchTool } from "./tools.ts";
import { provisionForkWorktree } from "./worktree-isolation.ts";

useTempDirCleanup();

const execFileAsync = promisify(execFile);
const MIB = 1024 * 1024;

function localBox(workRoot: string, counts: "native" | "padded" = "native"): BoxClient {
  return {
    async exec(command: string) {
      try {
        const { stdout, stderr } = await execFileAsync("/bin/sh", ["-lc", command], { cwd: workRoot, maxBuffer: 64 * MIB });
        // Exercise padded wc output on Linux too. Leave the other fixtures on native output.
        const output = counts === "padded"
          ? stdout.replace(/^(__PATCH_BYTES__|__UNTRACKED__)[ \t]*(?=\d)/gm, "$1    ")
          : stdout;
        return { exit_code: 0, stdout: output, stderr, timed_out: false };
      } catch (error) {
        const err = error as { code?: number; stdout?: string; stderr?: string };
        return { exit_code: typeof err.code === "number" ? err.code : 1, stdout: err.stdout ?? "", stderr: err.stderr ?? String(error), timed_out: false };
      }
    },
  } as unknown as BoxClient;
}

async function sh(root: string, command: string): Promise<string> {
  const res = await localBox(root).exec(command);
  assert.equal(res.exit_code, 0, `${command}\n${res.stderr}`);
  return res.stdout;
}

async function initRepo(root: string): Promise<string> {
  const repo = join(root, "repo");
  await sh(root,
    `mkdir -p "${repo}" && cd "${repo}" && git init -q -b main && ` +
      `git config user.email "test@example.com" && git config user.name "Test" && ` +
      `printf "base\\n" > app.txt && printf "other\\n" > other.txt && printf "gone\\n" > gone.txt && ` +
      `git add . && git commit -q -m init`
  );
  return repo;
}

async function parentSnapshot(root: string, repo: string): Promise<string> {
  return sh(root, `cd "${repo}" && git status --porcelain=v1 -z | od -c && git diff HEAD | od -c && git log --oneline | od -c && git stash list | wc -l`);
}

async function provision(root: string, repo: string, forkId: string, counts: "native" | "padded" = "native") {
  const outcome = await provisionForkWorktree(localBox(root, counts), { cwd: repo, forkId, boxWorkDir: root, mode: "execute" });
  assert.equal(outcome.error, undefined);
  assert.ok(outcome.worktree, "worktree provisioned");
  return outcome.worktree!;
}

test("INV-3582: uncommitted tracked changes (unstaged, staged, deleted) are projected; parent unchanged", async () => {
  const root = tempDir("inv3582-dirty-");
  const repo = await initRepo(root);
  writeFileSync(join(repo, "app.txt"), "base\nparent unstaged edit\n");
  writeFileSync(join(repo, "other.txt"), "other staged edit\n");
  await sh(root, `cd "${repo}" && git add other.txt && rm gone.txt && printf "new tracked\\n" > added.txt && git add added.txt`);
  writeFileSync(join(repo, "scratch.log"), "untracked\n");
  const before = await parentSnapshot(root, repo);

  const wt = await provision(root, repo, "dirty-1", "padded");
  assert.equal(readFileSync(join(wt.path, "app.txt"), "utf8"), "base\nparent unstaged edit\n");
  assert.equal(readFileSync(join(wt.path, "other.txt"), "utf8"), "other staged edit\n");
  assert.equal(existsSync(join(wt.path, "gone.txt")), false, "a deletion in the parent is carried");
  assert.equal(readFileSync(join(wt.path, "added.txt"), "utf8"), "new tracked\n", "a staged new file is tracked and carried");
  assert.equal(existsSync(join(wt.path, "scratch.log")), false, "untracked files are not carried");
  assert.match(wt.projectionNotice ?? "", /已带入父目录/);
  assert.match(wt.projectionNotice ?? "", /1 个未跟踪文件/);
  assert.equal(existsSync(`${wt.path}.parent.patch`), false, "temporary patch removed");
  assert.equal(await parentSnapshot(root, repo), before, "parent checkout, index and history unchanged");
  assert.equal((await sh(root, `cd "${repo}" && git rev-list --count HEAD`)).trim(), "1", "no commit created in parent");
});

test("INV-3582: a clean parent behaves as before, with no notice", async () => {
  const root = tempDir("inv3582-clean-");
  const repo = await initRepo(root);
  const wt = await provision(root, repo, "clean-1");
  assert.equal(readFileSync(join(wt.path, "app.txt"), "utf8"), "base\n");
  assert.equal(wt.projectionNotice, undefined);
});

test("INV-3582: a clean parent with only untracked files stays at HEAD and notes them", async () => {
  const root = tempDir("inv3582-untracked-");
  const repo = await initRepo(root);
  writeFileSync(join(repo, "notes.txt"), "loose\n");
  const wt = await provision(root, repo, "untracked-1");
  assert.equal(existsSync(join(wt.path, "notes.txt")), false);
  assert.match(wt.projectionNotice ?? "", /1 个未跟踪文件，未带入/);
  assert.doesNotMatch(wt.projectionNotice ?? "", /基于 HEAD/);
});

test("INV-3582: a changed file over 16 MiB falls back to HEAD with the reason", async () => {
  const root = tempDir("inv3582-big-");
  const repo = await initRepo(root);
  writeFileSync(join(repo, "big.bin"), Buffer.alloc(1));
  await sh(root, `cd "${repo}" && git add big.bin && git commit -q -m big`);
  writeFileSync(join(repo, "big.bin"), Buffer.alloc(16 * MIB + 1, 7));
  writeFileSync(join(repo, "app.txt"), "small edit\n");
  const wt = await provision(root, repo, "big-1");
  assert.equal(readFileSync(join(wt.path, "app.txt"), "utf8"), "base\n", "nothing projected when over the cap");
  assert.equal(readFileSync(join(wt.path, "big.bin")).length, 1);
  assert.match(wt.projectionNotice ?? "", /子任务基于 HEAD，父目录的未提交改动未带入/);
  assert.match(wt.projectionNotice ?? "", /单文件上限/);
});

test("INV-3582: changed files over 64 MiB in total fall back to HEAD with the reason", async () => {
  const root = tempDir("inv3582-total-");
  const repo = await initRepo(root);
  for (const name of ["a", "b", "c", "d", "e"]) writeFileSync(join(repo, `${name}.bin`), `${name}\n`);
  await sh(root, `cd "${repo}" && git add . && git commit -q -m bins`);
  for (const name of ["a", "b", "c", "d", "e"]) writeFileSync(join(repo, `${name}.bin`), Buffer.alloc(13 * MIB, name.charCodeAt(0)));
  const wt = await provision(root, repo, "total-1");
  assert.equal(readFileSync(join(wt.path, "a.bin"), "utf8"), "a\n");
  assert.match(wt.projectionNotice ?? "", /子任务基于 HEAD，父目录的未提交改动未带入/);
  assert.match(wt.projectionNotice ?? "", /总量上限/);
});

test("INV-3582: a changed symlink is not projected; child stays at HEAD with the reason", async () => {
  const root = tempDir("inv3582-link-");
  const repo = await initRepo(root);
  symlinkSync("app.txt", join(repo, "link.txt"));
  await sh(root, `cd "${repo}" && git add link.txt && git commit -q -m link`);
  await sh(root, `cd "${repo}" && rm link.txt`);
  symlinkSync("other.txt", join(repo, "link.txt"));
  writeFileSync(join(repo, "app.txt"), "edit beside link\n");
  const wt = await provision(root, repo, "link-1");
  assert.equal(readlinkSync(join(wt.path, "link.txt")), "app.txt");
  assert.equal(readFileSync(join(wt.path, "app.txt"), "utf8"), "base\n");
  assert.ok(lstatSync(join(repo, "link.txt")).isSymbolicLink());
  assert.match(wt.projectionNotice ?? "", /子任务基于 HEAD，父目录的未提交改动未带入/);
  assert.match(wt.projectionNotice ?? "", /符号链接/);
});

test("INV-3582: a patch that does not apply cleanly falls back to HEAD with the reason", async () => {
  const root = tempDir("inv3582-conflict-");
  const repo = await initRepo(root);
  // A post-checkout hook makes the fresh child differ from HEAD, so the parent's patch conflicts.
  const hooks = join(repo, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "post-checkout"), "#!/bin/sh\nprintf 'hook changed\\n' > app.txt\n");
  chmodSync(join(hooks, "post-checkout"), 0o755);
  writeFileSync(join(repo, "app.txt"), "parent edit\n");
  const wt = await provision(root, repo, "conflict-1");
  assert.equal(readFileSync(join(wt.path, "app.txt"), "utf8"), "base\n", "child reset to HEAD");
  assert.equal((await sh(root, `cd "${wt.path}" && git status --porcelain | wc -l`)).trim(), "0");
  assert.match(wt.projectionNotice ?? "", /子任务基于 HEAD，父目录的未提交改动未带入/);
  assert.match(wt.projectionNotice ?? "", /补丁未能干净应用/);
  assert.equal(readFileSync(join(repo, "app.txt"), "utf8"), "parent edit\n");
});

function forkHarness(root: string, box: BoxClient) {
  const registry = new AgentRegistry(join(root, "agents"));
  const agent = registry.create({ name: "Ada", title: "Product Engineer" });
  const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
  const prompts: string[] = [];
  const bus = new TestBus(registry, async (record, inbound: readonly InboundMessage[], _signal, conversation) => {
    if (conversation === "main") return;
    prompts.push(inbound.map(message => message.text).join("\n"));
    registry.appendTranscript(record.id, { role: "assistant", text: 'worked\nHANDOFF: {"status":"done"}', at: new Date().toISOString() }, conversation);
  });
  const context = { agent, registry, bus, box, boxWorkDir: root, pendingWork, conversation: "main" } as unknown as Parameters<typeof dispatchTool>[2];
  return { prompts, context };
}

test("INV-3582: the child prompt and the parent handoff carry the projection notice", async () => {
  const root = tempDir("inv3582-fork-");
  const repo = await initRepo(root);
  writeFileSync(join(repo, "app.txt"), "parent edit\n");
  const ok = forkHarness(root, localBox(root));
  const result = await dispatchTool("Fork", { briefs: [{ title: "Continue", scope: "Keep editing app.txt", mode: "execute", cwd: repo }] }, ok.context);
  assert.equal(result.isError, undefined, result.text);
  assert.equal(ok.prompts.length, 1);
  assert.match(ok.prompts[0]!, /## Parent Working Tree\n已带入父目录/);
  assert.match(result.text, /已带入父目录/);

  const root2 = tempDir("inv3582-fork-link-");
  const repo2 = await initRepo(root2);
  symlinkSync("app.txt", join(repo2, "link.txt"));
  await sh(root2, `cd "${repo2}" && git add link.txt && git commit -q -m link && rm link.txt`);
  symlinkSync("other.txt", join(repo2, "link.txt"));
  const bad = forkHarness(root2, localBox(root2));
  const result2 = await dispatchTool("Fork", { briefs: [{ title: "Continue", scope: "Keep editing", mode: "execute", cwd: repo2 }] }, bad.context);
  assert.equal(bad.prompts.length, 1);
  assert.match(bad.prompts[0]!, /子任务基于 HEAD，父目录的未提交改动未带入（涉及符号链接/);
  assert.match(result2.text, /子任务基于 HEAD，父目录的未提交改动未带入（涉及符号链接/);
});
