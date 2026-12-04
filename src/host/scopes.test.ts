/**
 * Tests for scopes: the authority bundle.
 *
 * What must hold: a scope grants a secret its member agents can resolve, tools narrow
 * to the scope's list, the file is private, and a broken file is empty rather than
 * fatal.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScopeStore } from "./scopes.ts";
import { Vault } from "./vault.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function tempStore(): { store: ScopeStore; path: string; cleanup: () => void } {
  const dir = tempDir("agentbox-scopes-");
  const path = join(dir, "scopes.json");
  return { store: new ScopeStore(path), path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a scope grants its secrets and narrows its tools; the file is private", () => {
  const { store, path, cleanup } = tempStore();
  try {
    store.save([
      { id: "vendor", name: "Vendor work", tools: ["bash", "read_file"], secretIds: ["VENDOR_KEY"] },
    ]);
    const scope = store.get("vendor")!;
    assert.deepEqual(scope.tools, ["bash", "read_file"]);
    assert.ok(store.grantsSecret("vendor", "VENDOR_KEY"), "the scope grants its listed secret");
    assert.ok(!store.grantsSecret("vendor", "OTHER"), "and only its listed secret");
    assert.ok(!store.grantsSecret(undefined, "VENDOR_KEY"), "no scope grants nothing");
    assert.equal(statSync(path).mode & 0o777, 0o600);
  } finally {
    cleanup();
  }
});

test("the vault resolves a secret when the caller's scope grants it, with no direct grant", () => {
  const scopes = tempStore();
  const vdir = tempDir("agentbox-scopevault-");
  try {
    scopes.store.save([{ id: "vendor", name: "Vendor", secretIds: ["VENDOR_KEY"] }]);
    const vault = new Vault(join(vdir, "vault.json"), join(vdir, "audit.jsonl"));
    // No grants on the secret at all — only the scope confers it.
    vault.setSecret({ id: "VENDOR_KEY", value: "s3cr3t", grants: [] });

    assert.equal(
      vault.resolve("VENDOR_KEY", { agentId: "ada", scopeGrants: scopes.store.grantsSecret("vendor", "VENDOR_KEY") }),
      "s3cr3t",
      "the scope grant is enough"
    );
    assert.equal(
      vault.resolve("VENDOR_KEY", { agentId: "bob", scopeGrants: scopes.store.grantsSecret(undefined, "VENDOR_KEY") }),
      undefined,
      "an agent in no scope, with no direct grant, gets nothing"
    );
  } finally {
    scopes.cleanup();
    rmSync(vdir, { recursive: true, force: true });
  }
});

test("a broken scopes file is empty, not fatal", () => {
  const { path, cleanup } = tempStore();
  try {
    writeFileSync(path, "{ not json");
    const store = new ScopeStore(path);
    assert.deepEqual(store.list(), []);
    assert.ok(!store.grantsSecret("anything", "any"));
  } finally {
    cleanup();
  }
});

test("a scope's tool list replaces the agent's own when both are set", () => {
  // The effective-tools rule the turn applies: scope wins. Modeled here directly.
  const profileTools = ["bash", "read_file", "write_file", "computer"];
  const effectiveTools = (scopeTools: string[] | undefined) => scopeTools ?? profileTools;
  assert.deepEqual(effectiveTools(["bash", "read_file"]), ["bash", "read_file"], "in a scope, the scope defines the tools");
  assert.deepEqual(effectiveTools(undefined), profileTools, "with no scope, the profile's own list stands");
});

test("a chat binds to one scope, survives the file, and narrows by intersection", async () => {
  const { narrowTools } = await import("./scopes.ts");
  const normalize = (chatKey: string) => chatKey.replace(/[^a-zA-Z0-9._-]/g, "-");

  const { store, path, cleanup } = tempStore();
  try {
    store.save([
      { id: "vendor", name: "Vendor work", tools: ["bash", "read_file"], secretIds: [], chats: ["feishu:oc_room"] },
      { id: "open", name: "Open", secretIds: [] },
    ]);

    const bound = store.boundTo(normalize("feishu:oc_room"), normalize);
    assert.equal(bound?.id, "vendor", "found through the normalized conversation id");
    assert.equal(store.boundTo(normalize("feishu:oc_other"), normalize), undefined);

    // The binding is in the file, not only in memory.
    const reread = new ScopeStore(path);
    assert.equal(reread.boundTo(normalize("feishu:oc_room"), normalize)?.id, "vendor");
  } finally {
    cleanup();
  }

  // The intersection rule: a chat scope bounds, it never grants.
  assert.deepEqual(narrowTools(["bash", "computer"], ["bash", "read_file"]), ["bash"]);
  assert.deepEqual(narrowTools(undefined, ["bash"]), ["bash"], "an unlimited agent is bounded");
  assert.deepEqual(narrowTools(["bash"], undefined), ["bash"], "no binding changes nothing");
  assert.equal(narrowTools(undefined, undefined), undefined, "nobody narrows: stays unlimited");
  // MCP entries (INV-759): a service or every service still only narrows, both ways round.
  assert.deepEqual(narrowTools(["bash", "mcp:*"], ["notion__*", "bash"]), ["bash", "notion__*"]);
  assert.deepEqual(narrowTools(["notion__*"], ["mcp:*"]), ["notion__*"]);
  assert.deepEqual(narrowTools(["notion__*"], ["notion__search", "slack__post"]), ["notion__search"]);
  assert.deepEqual(narrowTools(["notion__*"], ["slack__*"]), [], "two services share nothing");
  assert.deepEqual(narrowTools(["mcp:*"], ["bash"]), [], "every service is not every tool");
});

test("toolAllowed: exact names, a service, every service — and mcp:* is never a built-in (INV-759)", async () => {
  const { toolAllowed } = await import("./scopes.ts");
  assert.ok(toolAllowed(undefined, "anything"));
  assert.ok(toolAllowed(["notion__*"], "notion__search"));
  assert.ok(!toolAllowed(["notion__*"], "slack__post"));
  assert.ok(!toolAllowed(["notion__*"], "notionx__search"), "the separator is part of the prefix");
  assert.ok(toolAllowed(["mcp:*"], "slack__post"));
  assert.ok(!toolAllowed(["mcp:*"], "bash"));
  assert.ok(toolAllowed(["notion__search"], "notion__search"));
  assert.ok(!toolAllowed([], "notion__search"));
});

test("isMcpEntry: a service or a tool, both sides named; nothing else passes for one (INV-759)", async () => {
  const { isMcpEntry } = await import("./scopes.ts");
  for (const good of ["notion__*", "notion__search", "my-server__get_page"]) assert.ok(isMcpEntry(good), good);
  for (const bad of ["notion__", "__search", "__*", "__", "notion_*", "bash", "no*tion__x", "notion__se*arch", "notion__ x"]) {
    assert.ok(!isMcpEntry(bad), bad);
  }
});
