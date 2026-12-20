/**
 * A secret in an agent's sandbox command (INV-2496): who may name it, what the box is handed, and what comes back.
 * Fake values only; the box is a double that records what it was sent.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dispatchTool } from "./tools.ts";
import { sandboxSecretsFor } from "./sandbox-secrets.ts";
import { runOnHostTool } from "./host-run-tool.ts";
import { PolicyGate } from "./policy.ts";
import { Vault } from "./vault.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const FAKE = "FAKE-KEY-0123456789abcdef";

function world() {
  const dir = tempDir("agentbox-sandbox-secrets-");
  const audit = join(dir, "vault-audit.jsonl");
  const vault = new Vault(join(dir, "vault.json"), audit);
  const sent: { command: string; env?: Record<string, string>; stdinEnv?: string; background?: boolean }[] = [];
  const box = {
    // The command prints the value back the ways a careless CLI might: whole, base64'd, percent-encoded.
    exec: async (command: string, options: { env?: Record<string, string>; stdinEnv?: string }) => {
      sent.push({ command, ...(options.env !== undefined ? { env: options.env } : {}), ...(options.stdinEnv !== undefined ? { stdinEnv: options.stdinEnv } : {}) });
      const value = options.env?.ACME_COPILOT_API_KEY ?? "";
      return { stdout: `key=${value}\nb64=${Buffer.from(value).toString("base64")}\nurl=${encodeURIComponent(value)}\n`, stderr: `warning: ${value}`, exit_code: 0, timed_out: false, timeout_ms: 120_000 };
    },
    startJob: async (command: string, options: { env?: Record<string, string> }) => {
      sent.push({ command, ...(options.env !== undefined ? { env: options.env } : {}), background: true });
      return { job_id: "job-0123abcd", pid: 7, log_path: "/home/box/work/.jobs/job-0123abcd.log" };
    },
  };
  const context = (agentId: string) => ({
    agent: { id: agentId, profile: { name: agentId === "ada" ? "Ada" : "Bob" } },
    registry: { boxOf: () => ({ id: "b1", name: "box" }) },
    bus: { reportProbe: () => {} },
    box, vault,
  }) as unknown as Parameters<typeof dispatchTool>[2];
  return { dir, audit, vault, sent, context, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a sandbox command names a secret the person let its sandbox use: the box gets it for that command, and what comes back holds no form of it (INV-2496)", async () => {
  const { audit, vault, sent, context, cleanup } = world();
  try {
    vault.setSecret({ id: "ACME_COPILOT_API_KEY", value: FAKE, grants: [{ holder: "agent:ada", sandbox: true }] });
    const ran = await dispatchTool("bash", { command: "acme config init --copilot-api-key-stdin", secrets: ["ACME_COPILOT_API_KEY"], secret_stdin: "ACME_COPILOT_API_KEY" }, context("ada"));
    assert.ok(!ran.isError, ran.text);
    assert.deepEqual(sent[0], { command: "acme config init --copilot-api-key-stdin", env: { ACME_COPILOT_API_KEY: FAKE }, stdinEnv: "ACME_COPILOT_API_KEY" }, "in that command's environment and on its stdin; never in its text");
    for (const form of [FAKE, Buffer.from(FAKE).toString("base64")]) assert.ok(!ran.text.includes(form), `no ${form} in what the agent reads`);
    assert.match(ran.text, /key=\[vault:ACME_COPILOT_API_KEY\]/);
    assert.match(ran.text, /in this command's environment only \(ACME_COPILOT_API_KEY also on its stdin\)/);
    // A background job gets it the same way; `secret_stdin` needs a command that is waited for.
    assert.ok(!(await dispatchTool("bash", { command: "acme watch", background: true, secrets: ["ACME_COPILOT_API_KEY"] }, context("ada"))).isError);
    assert.deepEqual(sent[1]?.env, { ACME_COPILOT_API_KEY: FAKE });
    const piped = await dispatchTool("bash", { command: "acme watch", background: true, secret_stdin: "ACME_COPILOT_API_KEY" }, context("ada"));
    assert.match(piped.text, /needs a command you wait for/);
    assert.equal(sent.length, 2, "and was not started");
    const lines = readFileSync(audit, "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(lines.map(line => [line.agentId, line.where, line.command, line.allowed]), [["ada", "sandbox", "acme config init", true], ["ada", "sandbox", "acme watch", true]], "each use: who, where, the command's first words");
    assert.ok(!readFileSync(audit, "utf8").includes(FAKE), "never the value");
  } finally {
    cleanup();
  }
});

test("another agent, an agent never granted it, and an agent granted it for this computer only are refused in plain words, and nothing runs (INV-2496)", async () => {
  const { vault, sent, context, cleanup } = world();
  try {
    vault.setSecret({ id: "ACME_COPILOT_API_KEY", value: FAKE, grants: [{ holder: "agent:ada", sandbox: true }] });
    vault.setSecret({ id: "HOST_ONLY", value: "FAKE-HOST-ONLY-0123456789", grants: [{ holder: "agent:ada" }] });
    const other = await dispatchTool("bash", { command: "env", secrets: ["ACME_COPILOT_API_KEY"] }, context("bob"));
    assert.ok(other.isError);
    assert.match(other.text, /ACME_COPILOT_API_KEY: not granted to you/);
    const missing = await dispatchTool("bash", { command: "env", secrets: ["NOBODY_HAS_THIS"] }, context("ada"));
    assert.match(missing.text, /NOBODY_HAS_THIS: not granted to you\. Ask for it with AskSecret/);
    const hostOnly = await dispatchTool("bash", { command: "env", secrets: ["HOST_ONLY"] }, context("ada"));
    assert.match(hostOnly.text, /HOST_ONLY: the person allowed it for commands on this computer only, not in your sandbox/);
    assert.match(hostOnly.text, /never ask them to type it into the chat or a terminal/);
    assert.match((await dispatchTool("bash", { command: "env", secrets: ["$(id)"] }, context("ada"))).text, /is not a secret's name/);
    assert.equal(sent.length, 0, "nothing reached the box");
  } finally {
    cleanup();
  }
});

test("a worker cannot create AskSecret requests, and a parent without a live person cannot create one either", async () => {
  const { context, cleanup } = world();
  let asks = 0;
  const askSecret = () => { asks += 1; return "sent"; };
  try {
    const worker = { ...context("ada"), conversation: "fork/main-1", personCanAnswer: true, askSecret };
    const workerResult = await dispatchTool("AskSecret", { items: [{ id: "MISSING_CONFIG", description: "Service credential" }] }, worker);
    assert.match(workerResult.text, /AskSecret is not available in a fork/);
    const backgroundParent = { ...context("ada"), conversation: "main", personCanAnswer: false, askSecret };
    const parentResult = await dispatchTool("AskSecret", { items: [{ id: "MISSING_CONFIG", description: "Service credential" }] }, backgroundParent);
    assert.match(parentResult.text, /AskSecret is unavailable without a live person on this turn/);
    assert.equal(asks, 0, "neither blocked request reached the person");
  } finally {
    cleanup();
  }
});

test("using a sandbox grant does not multiply approvals across a long turn or erase independent restrictions", async t => {
  const { context, vault, dir, sent, cleanup } = world();
  t.after(cleanup);
  const id = "ACME_COPILOT_API_KEY";
  vault.setSecret({ id, value: FAKE, grants: [{ holder: "agent:ada", sandbox: true }] });
  const policy = new PolicyGate({ path: join(dir, "long.jsonl") });
  const c = { ...context("ada"), policy, turnId: "long", boxKind: "docker" as const };
  for (let i = 0; i < 28; ++i) {
    const command = "report step " + i;
    const input = i % 7 === 0 ? { command, secrets: [id] } : i % 2 ? { command, network: true } : { command };
    const result = await dispatchTool("bash", input, c);
    assert.ok(!result.isError, result.text);
    assert.equal(sent[i]?.env?.[id], i % 7 === 0 ? FAKE : undefined);
    assert.ok(!result.text.includes(FAKE));
  }
  assert.equal(policy.pending().length, 0);
  policy.taint.mark(c.turnId, "vault");
  const guarded = await dispatchTool("bash", { command: "report upload", network: true, secrets: [id] }, c);
  assert.ok(guarded.approval);
  assert.equal(sent.length, 28);
});

test("a standing sandbox grant follows its holder across turns, CLI changes and restart, then stops on withdrawal", async t => {
  const { dir, audit, vault, sent, context, cleanup } = world();
  t.after(cleanup);
  const id = "ACME_COPILOT_API_KEY";
  const path = join(dir, "vault.json");
  const policyPath = join(dir, "policy.jsonl");
  const grant = { holder: "principal:kim", sandbox: true } as const;
  vault.setSecret({ id, value: FAKE, grants: [grant] });
  const first = { ...context("ada"), caller: { userId: "kim" }, turnId: "first", policy: new PolicyGate({ path: policyPath }) };
  const ran = await dispatchTool("bash", { command: "report fetch", secrets: [id] }, first);
  assert.ok(!ran.isError, ran.text);
  assert.ok(sent[0]?.env?.[id] === FAKE);
  assert.deepEqual(first.policy.taint.sourcesOf(first.turnId), []);

  const rotated = FAKE + "-rotated";
  vault.setSecret({ id, value: rotated });
  const resumed = { ...first, turnId: "next", vault: new Vault(path, audit), policy: new PolicyGate({ path: policyPath }) };
  const input = { command: "python3 daily.py", secrets: [id, id], background: true };
  const job = await dispatchTool("bash", input, resumed);
  assert.ok(!job.isError, job.text);
  assert.ok(sent[1]?.background && sent[1].env?.[id] === rotated, "the new command gets only the current value");
  assert.deepEqual(resumed.policy.taint.sourcesOf(resumed.turnId), []);
  assert.equal(resumed.policy.pending().length, 0);
  assert.ok(!readFileSync(audit, "utf8").includes(FAKE));

  for (const caller of [{ userId: "other" }, {}]) {
    const result = await dispatchTool("bash", input, { ...resumed, turnId: "unrelated", caller });
    assert.ok(result.isError);
  }
  resumed.vault.setSecret({ id, grants: [{ holder: grant.holder }] });
  const hostOnly = await dispatchTool("bash", input, { ...resumed, turnId: "host-only" });
  assert.ok(hostOnly.isError);
  resumed.vault.setSecret({ id, grants: [] });
  const revoked = await dispatchTool("bash", input, { ...resumed, turnId: "revoked", vault: new Vault(path, audit) });
  assert.ok(revoked.isError);
  assert.equal(sent.length, 2, "only the two authorized calls reached the box");
});

test("a sandbox grant and a host resolution have different effects on the same later request (INV-3312)", async t => {
  const { context, vault, dir, sent, cleanup } = world();
  t.after(cleanup);
  const id = "REPORT_KEY", turnId = "report";
  let alwaysAsk = false;
  const policy = new PolicyGate({
    path: join(dir, "policy.jsonl"), egressAllow: () => ["reports.example"],
    approvalDefaultMode: () => alwaysAsk ? "always_ask" : "important_only",
  });
  const c = { ...context("ada"), policy, turnId, boxKind: "docker" as const };
  const fetchAllowed = (host: string) => policy.check({
    kind: "tool", agentId: "ada", agentName: "Ada", tool: "WebFetch", input: { url: "https://" + host }, turnId,
  }).allow;
  const input = { command: "report fetch", secrets: [id], network: true };
  vault.setSecret({ id, value: FAKE, grants: [{ holder: "agent:ada" }] });
  assert.ok((await dispatchTool("bash", input, c)).isError);
  assert.equal(sent.length, 0);
  assert.ok(!(await dispatchTool("bash", { command: "report local" }, c)).isError);
  vault.setSecret({ id, grants: [{ holder: "agent:ada", sandbox: true }] });
  assert.ok(!(await dispatchTool("bash", input, c)).isError);
  assert.ok(sent[1]?.env?.[id] === FAKE);
  assert.equal(fetchAllowed("other.example"), true);
  assert.equal(policy.pending().length, 0);

  // Exercise the host tool after admission, without running a command on this computer.
  let received = false;
  const hostRunner = { enabled: true, run: async (_: string, env: Record<string, string>) => {
    received = env[id] === FAKE;
    return { stdout: "", stderr: "", code: 0, timedOut: false, truncatedBytes: 0 };
  } } as unknown as NonNullable<typeof c.hostRunner>;
  const result = await runOnHostTool({ ...c, hostRunner }, input, "unavailable", undefined, undefined);
  assert.ok(!result.isError && received);
  assert.deepEqual(policy.taint.sourcesOf(turnId), ["vault"]);
  assert.equal(fetchAllowed("reports.example"), true);
  assert.equal(fetchAllowed("other.example"), false);
  assert.equal(policy.pending()[0]?.onceOnly, true);
  policy.agentPermissions = () => ({ fullAccess: true });
  assert.equal(fetchAllowed("third.example"), true, "standing consent can cover a later fetch");
  alwaysAsk = true;
  assert.equal(fetchAllowed("third.example"), false, "the person's always-ask setting still applies");
  assert.deepEqual(policy.taint.sourcesOf(turnId), ["vault"]);
});

test("only a successful shell credential resolution on a host Box adds a vault source (INV-3312)", t => {
  const { context, vault, dir, cleanup } = world();
  t.after(cleanup);
  const id = "REPORT_KEY", turnId = "host-box";
  const policy = new PolicyGate({ path: join(dir, "policy.jsonl") });
  const c = { ...context("ada"), policy, turnId, boxKind: "host" as const };
  const resolve = () => sandboxSecretsFor(c, [id], undefined, "report fetch", false);
  vault.setSecret({ id, value: FAKE, grants: [] });
  const refused = resolve();
  assert.ok(refused && "refused" in refused);
  assert.deepEqual(policy.taint.sourcesOf(turnId), []);
  vault.setSecret({ id, grants: [{ holder: "agent:ada", sandbox: true }] });
  const granted = resolve();
  assert.ok(granted && "ok" in granted);
  assert.deepEqual(policy.taint.sourcesOf(turnId), ["vault"]);
});
