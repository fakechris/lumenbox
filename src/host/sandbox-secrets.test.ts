/**
 * A secret in an agent's sandbox command (INV-2496): who may name it, what the box is handed, and what comes back.
 * Fake values only; the box is a double that records what it was sent.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { dispatchTool } from "./tools.ts";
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
      const value = options.env?.AIMDR_COPILOT_API_KEY ?? "";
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
    vault.setSecret({ id: "AIMDR_COPILOT_API_KEY", value: FAKE, grants: [{ holder: "agent:ada", sandbox: true }] });
    const ran = await dispatchTool("bash", { command: "aimdr config init --copilot-api-key-stdin", secrets: ["AIMDR_COPILOT_API_KEY"], secret_stdin: "AIMDR_COPILOT_API_KEY" }, context("ada"));
    assert.ok(!ran.isError, ran.text);
    assert.deepEqual(sent[0], { command: "aimdr config init --copilot-api-key-stdin", env: { AIMDR_COPILOT_API_KEY: FAKE }, stdinEnv: "AIMDR_COPILOT_API_KEY" }, "in that command's environment and on its stdin; never in its text");
    for (const form of [FAKE, Buffer.from(FAKE).toString("base64")]) assert.ok(!ran.text.includes(form), `no ${form} in what the agent reads`);
    assert.match(ran.text, /key=\[vault:AIMDR_COPILOT_API_KEY\]/);
    assert.match(ran.text, /in this command's environment only \(AIMDR_COPILOT_API_KEY also on its stdin\)/);
    // A background job gets it the same way; `secret_stdin` needs a command that is waited for.
    assert.ok(!(await dispatchTool("bash", { command: "aimdr watch", background: true, secrets: ["AIMDR_COPILOT_API_KEY"] }, context("ada"))).isError);
    assert.deepEqual(sent[1]?.env, { AIMDR_COPILOT_API_KEY: FAKE });
    const piped = await dispatchTool("bash", { command: "aimdr watch", background: true, secret_stdin: "AIMDR_COPILOT_API_KEY" }, context("ada"));
    assert.match(piped.text, /needs a command you wait for/);
    assert.equal(sent.length, 2, "and was not started");
    const lines = readFileSync(audit, "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(lines.map(line => [line.agentId, line.where, line.command, line.allowed]), [["ada", "sandbox", "aimdr config init", true], ["ada", "sandbox", "aimdr watch", true]], "each use: who, where, the command's first words");
    assert.ok(!readFileSync(audit, "utf8").includes(FAKE), "never the value");
  } finally {
    cleanup();
  }
});

test("another agent, an agent never granted it, and an agent granted it for this computer only are refused in plain words, and nothing runs (INV-2496)", async () => {
  const { vault, sent, context, cleanup } = world();
  try {
    vault.setSecret({ id: "AIMDR_COPILOT_API_KEY", value: FAKE, grants: [{ holder: "agent:ada", sandbox: true }] });
    vault.setSecret({ id: "HOST_ONLY", value: "FAKE-HOST-ONLY-0123456789", grants: [{ holder: "agent:ada" }] });
    const other = await dispatchTool("bash", { command: "env", secrets: ["AIMDR_COPILOT_API_KEY"] }, context("bob"));
    assert.ok(other.isError);
    assert.match(other.text, /AIMDR_COPILOT_API_KEY: not granted to you/);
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
