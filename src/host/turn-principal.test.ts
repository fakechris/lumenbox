/**
 * A member signed in on the web (`web:ada`) is one person on the roster (`ada`): their own key, saved in the Security
 * center as `principal:ada`, is theirs in their own turn (INV-3375). A key saved under the sign-in before INV-2819 still is.
 * Invented ids and fake values only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import { fixturePrompt } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { Orchestrator } from "./orchestrator.ts";
import { resolveProvider } from "./provider.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { dispatchTool } from "./tools.ts";
import { personOf, turnCaller, vaultPrincipal } from "./turn-principal.ts";
import { Vault } from "./vault.ts";
import { apiKeyId } from "./vault-names.ts";

useTempDirCleanup();

const roster = (id: string) => ({ "web:ada": "ada", "web:bob": "bob", ada: "ada", bob: "bob" })[id];

/** A key saved the way the Security center saves a member's own: at the member's address, granted to them. */
function saveOwn(vault: Vault, holder: string, name: string, value: string, sandbox = false) {
  vault.setSecret({ id: apiKeyId(vault.list(), name, `principal:${holder}`)!, value, grants: [{ holder: `principal:${holder}`, ...(sandbox ? { sandbox: true as const } : {}) }] });
}

test("a turn's caller carries the roster's id when the sign-in is another one, and the Vault reads by it, the sign-in kept for older grants", () => {
  assert.deepEqual(turnCaller("web:ada", undefined, roster), { userId: "web:ada", orgReader: undefined, personId: "ada" });
  assert.deepEqual(turnCaller("ada", undefined, roster), { userId: "ada", orgReader: undefined }, "a roster id is its own person");
  assert.deepEqual(turnCaller("web:nobody", undefined, roster), { userId: "web:nobody", orgReader: undefined }, "nobody on the roster: the sign-in stays the person");
  assert.equal(personOf({ userId: "web:ada", personId: "ada" }), "ada");
  assert.deepEqual(vaultPrincipal({ userId: "web:ada", personId: "ada" }), { principalId: "ada", identity: "web:ada" });
  assert.deepEqual(vaultPrincipal({ userId: "ada" }), { principalId: "ada" });
  assert.deepEqual(vaultPrincipal(undefined), {}, "nobody drives a schedule");
});

test("a web-signed-in member's own key reaches their sandbox command; one saved under the sign-in still does; another member's does not", async () => {
  const dir = tempDir("agentbox-turn-principal-");
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  saveOwn(vault, "ada", "ACME_API_KEY", "FAKE-ADA-0123456789", true);
  saveOwn(vault, "web:ada", "OLD_API_KEY", "FAKE-OLD-0123456789", true);
  saveOwn(vault, "bob", "BOB_API_KEY", "FAKE-BOB-0123456789", true);
  const sent: Record<string, string>[] = [];
  const box = { exec: async (_command: string, options: { env?: Record<string, string> }) => {
    sent.push(options.env ?? {});
    return { stdout: "ok\n", stderr: "", exit_code: 0, timed_out: false, timeout_ms: 120_000 };
  } };
  const context = (userId: string) => ({
    agent: { id: "agent-1", profile: { name: "Helper" } }, registry: { boxOf: () => ({ id: "b1", name: "box" }) }, bus: { reportProbe: () => {} },
    box, vault, caller: turnCaller(userId, undefined, roster),
  }) as unknown as Parameters<typeof dispatchTool>[2];

  const own = await dispatchTool("bash", { command: "acme sync", secrets: ["ACME_API_KEY", "OLD_API_KEY"] }, context("web:ada"));
  assert.ok(!own.isError, own.text);
  assert.deepEqual(sent[0], { ACME_API_KEY: "FAKE-ADA-0123456789", OLD_API_KEY: "FAKE-OLD-0123456789" });
  const other = await dispatchTool("bash", { command: "acme sync", secrets: ["BOB_API_KEY"] }, context("web:ada"));
  assert.match(other.text, /BOB_API_KEY: not granted to you/);
  assert.equal(sent.length, 1, "nothing ran with another member's key");
});

test("in a whole turn a web-signed-in member's saved key counts as theirs: AskSecret does not ask them for it again", async () => {
  const dir = tempDir("agentbox-turn-principal-");
  const saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const ada = registry.create({ name: "Helper" });
    const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
    saveOwn(vault, "ada", "ACME_API_KEY", "FAKE-ADA-0123456789", true);
    // A sandbox that answers every call; nothing in this turn runs a command.
    const box = new Proxy({ health: async () => ({ ok: true, resolution: undefined }), ensureDisplay: async () => ({ display: 1 }) },
      { get: (target, key) => (key in target ? target[key as keyof typeof target] : async () => ({})) }) as unknown as BoxClient;
    const asked: unknown[] = [];
    let result = "";
    const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const client = fakeModel(({ index, params }) => {
      if (index === 0) {
        return { id: "m1", type: "message", role: "assistant", model: "fake", stop_reason: "tool_use", stop_sequence: null, usage,
          content: [{ type: "tool_use", id: "t1", name: "AskSecret", input: { items: [{ id: "ACME_API_KEY", description: "The service key" }] } }] } as unknown as Anthropic.Message;
      }
      const last = params.messages.at(-1)?.content;
      result = JSON.stringify(last);
      return { id: "m2", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", stop_sequence: null, usage,
        content: [{ type: "text", text: "done", citations: null }] } as unknown as Anthropic.Message;
    });
    const orchestrator = new Orchestrator({
      registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, client, useBox: true, boxClient: box, inbox: null, turns: null, vault, askSecret: request => { asked.push(request); return "in the app"; }, personOf: roster,
    });
    assert.equal((await orchestrator.connectBox()).connected, true);
    await orchestrator.prompt(ada.id, "Sync the service.", { userId: "web:ada" }, fixturePrompt({ userId: "web:ada" }, {}));
    assert.match(result, /ACME_API_KEY: already saved for you/, result);
    assert.deepEqual(asked, [], "no card asked them for a key they have");
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});
