/**
 * INV-3581: when a fork asked for worktree isolation and the worktree could not be provisioned,
 * the child must not silently start in the parent's directory.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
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

useTempDirCleanup();

const execFileAsync = promisify(execFile);

type Failure = "nonzero" | "timeout" | "probe-timeout" | "probe-throws" | "unexpected-probe";

function localBox(workRoot: string, failure?: Failure): BoxClient {
  return {
    async exec(command: string) {
      if (failure === "probe-throws" && command.includes("rev-parse --show-toplevel")) {
        throw new Error("box exec channel broke");
      }
      if (failure === "probe-timeout" && command.includes("rev-parse --show-toplevel")) {
        return { exit_code: 0, stdout: "", stderr: "", timed_out: true };
      }
      if (failure === "unexpected-probe" && command.includes("rev-parse --show-toplevel")) {
        return { exit_code: 0, stdout: "garbage", stderr: "", timed_out: false };
      }
      if (command.includes("worktree add")) {
        if (failure === "nonzero") {
          return { exit_code: 128, stdout: "", stderr: "fatal: could not create work tree dir: simulated failure", timed_out: false };
        }
        if (failure === "timeout") {
          return { exit_code: 0, stdout: "", stderr: "", timed_out: true };
        }
      }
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
  } as unknown as BoxClient;
}

async function initRepo(root: string): Promise<string> {
  const repo = join(root, "repo");
  const sh = localBox(root);
  const res = await sh.exec(
    `mkdir -p "${repo}" && cd "${repo}" && git init -q -b main && ` +
      `git config user.email "test@example.com" && git config user.name "Test" && ` +
      `printf "base\\n" > app.txt && git add app.txt && git commit -q -m init`
  );
  assert.equal(res.exit_code, 0, res.stderr);
  return repo;
}

function setup(root: string, box: BoxClient) {
  const registry = new AgentRegistry(join(root, "agents"));
  const agent = registry.create({ name: "Ada", title: "Product Engineer" });
  const pendingWork = new PendingWork(join(root, "pending-work.jsonl"));
  pendingWork.forks = new ForkEvents(join(root, "fork-events.jsonl"));
  const children: { conversation: string; text: string }[] = [];
  const bus = new TestBus(registry, async (record, inbound: readonly InboundMessage[], _signal, conversation) => {
    if (conversation === "main") return;
    children.push({ conversation, text: inbound.map(message => message.text).join("\n") });
    registry.appendTranscript(
      record.id,
      { role: "assistant", text: 'worked\nHANDOFF: {"status":"done"}', at: new Date().toISOString() },
      conversation
    );
  });
  const context = { agent, registry, bus, box, boxWorkDir: root, pendingWork, conversation: "main" } as unknown as Parameters<
    typeof dispatchTool
  >[2];
  return { agent, registry, pendingWork, children, context };
}

const failures: { kind: Failure; reason: RegExp }[] = [
  { kind: "nonzero", reason: /git worktree add failed: fatal: could not create work tree dir: simulated failure/ },
  { kind: "timeout", reason: /git worktree add failed: timed out/ },
  { kind: "probe-timeout", reason: /git repository probe timed out/ },
  { kind: "probe-throws", reason: /box exec channel broke/ },
  { kind: "unexpected-probe", reason: /unexpected git probe output/ },
];

for (const { kind, reason } of failures) {
  test(`INV-3581: execute fork fails closed when worktree isolation cannot be provisioned (${kind})`, async () => {
    const root = tempDir(`inv3581-${kind}-`);
    const repo = await initRepo(root);
    const { agent, pendingWork, children, context } = setup(root, localBox(root, kind));
    const result = await dispatchTool("Fork", {
      briefs: [{ title: "Edit app", scope: "Change app.txt", mode: "execute", cwd: repo }],
    }, context);
    assert.equal(result.isError, true, result.text);
    assert.match(result.text, /No fork was started/);
    assert.match(result.text, reason);
    assert.equal(children.length, 0, "no child conversation was started in the parent directory");
    assert.equal(pendingWork.open().filter(item => item.kind === "fork").length, 0, "the refused fork is closed in the ledger");
    const forks = pendingWork.forks!.children(agent.id);
    assert.ok(forks.every(fork => fork.worktreePath === undefined));
    assert.equal(existsSync(join(root, ".worktrees")) ? readdirSync(join(root, ".worktrees")).length : 0, 0);
  });
}

test("INV-3581: explicit isolation worktree on an explore fork also fails closed", async () => {
  const root = tempDir("inv3581-explore-wt-");
  const repo = await initRepo(root);
  const { children, context } = setup(root, localBox(root, "nonzero"));
  const result = await dispatchTool("Fork", {
    briefs: [{ title: "Look", scope: "Read app.txt", mode: "explore", isolation: "worktree", cwd: repo }],
  }, context);
  assert.equal(result.isError, true, result.text);
  assert.equal(children.length, 0);
});

test("INV-3581: a normal execute fork still gets its isolated worktree", async () => {
  const root = tempDir("inv3581-ok-");
  const repo = await initRepo(root);
  const { agent, pendingWork, children, context } = setup(root, localBox(root));
  const result = await dispatchTool("Fork", {
    briefs: [{ title: "Edit app", scope: "Change app.txt", mode: "execute", cwd: repo }],
  }, context);
  assert.equal(result.isError, undefined, result.text);
  assert.equal(children.length, 1);
  assert.match(children[0]!.text, /## Isolated Workspace/);
  const fork = pendingWork.forks!.children(agent.id)[0]!;
  assert.ok(fork.worktreePath, "fork recorded its worktree");
});

test("INV-3581: non-git directory, explore, and explicit shared keep running without a worktree", async () => {
  for (const variant of ["non-git", "explore", "shared"] as const) {
    const root = tempDir(`inv3581-${variant}-`);
    const repo = await initRepo(root);
    const plain = join(root, "plain");
    mkdirSync(plain);
    // Even if a worktree add would fail, these paths never ask for one.
    const { children, context } = setup(root, localBox(root, "nonzero"));
    const brief =
      variant === "non-git"
        ? { title: "Plain", scope: "Work in plain dir", mode: "execute", cwd: plain }
        : variant === "explore"
          ? { title: "Explore", scope: "Read app.txt", mode: "explore", cwd: repo }
          : { title: "Shared", scope: "Change app.txt", mode: "execute", isolation: "shared", cwd: repo };
    const result = await dispatchTool("Fork", { briefs: [brief] }, context);
    assert.equal(result.isError, undefined, `${variant}: ${result.text}`);
    assert.equal(children.length, 1, `${variant}: child started`);
    assert.doesNotMatch(children[0]!.text, /## Isolated Workspace/);
  }
});

test("INV-3581: in a batch, only the fork whose worktree failed is refused; its sibling still runs", async () => {
  const root = tempDir("inv3581-batch-");
  const repo = await initRepo(root);
  const base = localBox(root);
  let adds = 0;
  const box = {
    async exec(command: string, options?: unknown) {
      if (command.includes("worktree add") && ++adds === 2) {
        return { exit_code: 128, stdout: "", stderr: "fatal: simulated second add failure", timed_out: false };
      }
      return (base.exec as (c: string, o?: unknown) => Promise<unknown>)(command, options);
    },
  } as unknown as BoxClient;
  const { children, context } = setup(root, box);
  const result = await dispatchTool("Fork", {
    briefs: [
      { title: "First", scope: "Change app.txt", mode: "execute", cwd: repo },
      { title: "Second", scope: "Change app.txt too", mode: "execute", cwd: repo },
    ],
  }, context);
  assert.equal(result.isError, undefined, result.text);
  assert.equal(children.length, 1);
  assert.match(children[0]!.text, /First/);
  assert.match(result.text, /fork 2 NOT STARTED/);
  assert.match(result.text, /simulated second add failure/);
});
