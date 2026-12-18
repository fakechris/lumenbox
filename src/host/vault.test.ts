/**
 * Tests for the credential vault.
 *
 * The claims that matter are the safety ones: a value never leaves through a read
 * path, a resolve is refused unless a live grant covers the caller, an expired grant
 * is dead, and every resolution — allowed or refused — leaves an audit line.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "./vault.ts";

function tempVault(): { vault: Vault; path: string; audit: string; cleanup: () => void } {
  const dir = tempDir("agentbox-vault-");
  const path = join(dir, "vault.json");
  const audit = join(dir, "audit.jsonl");
  return { vault: new Vault(path, audit), path, audit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a value never leaves through list; the file is private", () => {
  const { vault, path, cleanup } = tempVault();
  try {
    vault.setSecret({ id: "GITHUB_TOKEN", description: "push token", value: "ghp_secret", grants: [] });
    const listed = vault.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.id, "GITHUB_TOKEN");
    assert.ok(!("value" in listed[0]!), "no value on a view");
    assert.ok(!JSON.stringify(listed).includes("ghp_secret"), "the value never leaves list()");
    assert.equal(statSync(path).mode & 0o777, 0o600);
  } finally {
    cleanup();
  }
});

test("resolve honours grants by agent, principal and wildcard; refuses otherwise", () => {
  const { vault, cleanup } = tempVault();
  try {
    vault.setSecret({
      id: "S1",
      value: "v1",
      grants: [{ holder: "agent:ada" }],
    });
    assert.equal(vault.resolve("S1", { agentId: "ada" }), "v1", "granted to this agent");
    assert.equal(vault.resolve("S1", { agentId: "bob" }), undefined, "not this one");

    vault.setSecret({ id: "S2", value: "v2", grants: [{ holder: "principal:chris" }] });
    assert.equal(
      vault.resolve("S2", { agentId: "anyone", principalId: "chris" }),
      "v2",
      "any agent Chris drives"
    );
    assert.equal(vault.resolve("S2", { agentId: "anyone", principalId: "sam" }), undefined);

    vault.setSecret({ id: "S3", value: "v3", grants: [{ holder: "*" }] });
    assert.equal(vault.resolve("S3", { agentId: "whoever" }), "v3", "everyone");

    assert.equal(vault.resolve("S1", { agentId: "ada" }, new Date()), "v1");
    // An unknown secret and a refused one are the same answer.
    assert.equal(vault.resolve("nope", { agentId: "ada" }), undefined);

    // The sandbox (INV-2496): only a grant the person opened to it, and never a box's bundle or scope.
    assert.equal(vault.resolve("S1", { agentId: "ada", where: "sandbox" }), undefined, "granted for this computer only");
    assert.equal(vault.resolve("S1", { agentId: "ada", where: "sandbox", scopeGrants: true }), undefined, "a scope does not open the sandbox");
    vault.setSecret({ id: "S1", grants: [{ holder: "agent:ada", sandbox: true }] });
    assert.equal(vault.resolve("S1", { agentId: "ada", where: "sandbox" }), "v1", "and its sandbox, once the person chose it");
    assert.equal(vault.resolve("S1", { agentId: "ada" }), "v1", "commands on this computer still");
    assert.equal(vault.resolve("S1", { agentId: "bob", where: "sandbox" }), undefined, "another agent's sandbox never");
    assert.deepEqual(new Vault(vault["path"], vault["auditPath"]).list().find(secret => secret.id === "S1")?.grants, [{ holder: "agent:ada", sandbox: true }], "kept across a reload");
  } finally {
    cleanup();
  }
});

test("an expired grant is dead; an unreadable expiry is treated as expired", () => {
  const { vault, path, audit, cleanup } = tempVault();
  try {
    const past = "2020-01-01T00:00:00Z";
    const future = "2999-01-01T00:00:00Z";
    vault.setSecret({ id: "S", value: "v", grants: [{ holder: "*", expiresAt: past }] });
    assert.equal(vault.resolve("S", { agentId: "a" }), undefined, "expired");

    vault.setSecret({ id: "S", value: "v", grants: [{ holder: "*", expiresAt: future }] });
    assert.equal(vault.resolve("S", { agentId: "a" }), "v", "still live");

    vault.setSecret({ id: "S", value: "v", grants: [{ holder: "*", expiresAt: "not a date" }] });
    assert.equal(vault.resolve("S", { agentId: "a" }), undefined, "a garbage expiry is not a licence");

    // A stored grant contains a non-string expiry. Loading must not silently turn it into a lasting grant.
    for (const expiresAt of [null, 0, {}, [future]]) {
      const grants = [{ holder: "agent:a", sandbox: true, expiresAt }, { holder: "agent:b", sandbox: true }];
      writeFileSync(path, JSON.stringify({ secrets: [{ id: "S", value: "v", grants }] }));
      const restored = new Vault(path, audit);
      for (const where of ["host", "sandbox"] as const) {
        assert.equal(restored.covers("S", { agentId: "a" }, new Date(), where), false, "invalid expiry stays invalid on restart");
        assert.equal(restored.covers("S", { agentId: "b" }, new Date(), where), true, "valid neighboring grant survives");
      }
    }
  } finally {
    cleanup();
  }
});

test("editing a description keeps the value without re-pasting it", () => {
  const { vault, cleanup } = tempVault();
  try {
    vault.setSecret({ id: "K", description: "first", value: "the-secret", grants: [{ holder: "*" }] });
    vault.setSecret({ id: "K", description: "renamed" }); // no value this time
    assert.equal(vault.resolve("K", { agentId: "a" }), "the-secret", "value survived the edit");
    assert.equal(vault.list()[0]!.description, "renamed");
  } finally {
    cleanup();
  }
});

test("every resolution — allowed or refused — leaves an audit line", () => {
  const { vault, audit, cleanup } = tempVault();
  try {
    vault.setSecret({ id: "S", value: "v", grants: [{ holder: "agent:ada" }] });
    vault.resolve("S", { agentId: "ada", agentName: "Ada", principalId: "chris" });
    vault.resolve("S", { agentId: "bob", agentName: "Bob" });
    vault.setSecret({ id: "S", grants: [{ holder: "agent:ada", sandbox: true }] });
    vault.resolve("S", { agentId: "ada", agentName: "Ada", where: "sandbox", command: "aimdr config init --copilot-api-key-stdin --base-url https://x.test" });

    const lines = readFileSync(audit, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.equal(lines.length, 3);
    // A use in the sandbox says where and the command's first words — never its arguments, never the value (INV-2496).
    assert.deepEqual([lines[2]!.where, lines[2]!.command, lines[2]!.allowed], ["sandbox", "aimdr config init", true]);
    assert.ok(!readFileSync(audit, "utf8").includes("\"v\""), "no value in the audit");
    assert.deepEqual(vault.lastUses().S, { agentId: "ada", agentName: "Ada", where: "sandbox", at: lines[2]!.at }, "the Secrets list's last use");
    assert.equal(lines[0]!.secretId, "S");
    assert.equal(lines[0]!.allowed, true);
    assert.equal(lines[0]!.principalId, "chris");
    assert.equal(lines[1]!.allowed, false, "the refusal is audited too");
    assert.equal(statSync(audit).mode & 0o777, 0o600);
  } finally {
    cleanup();
  }
});

test("a reload sees another writer's secret; a broken file is an empty vault", () => {
  const { vault, path, audit, cleanup } = tempVault();
  try {
    vault.setSecret({ id: "S", value: "v", grants: [{ holder: "*" }] });
    const other = new Vault(path, audit);
    assert.equal(other.resolve("S", { agentId: "a" }), "v", "second instance reads the file");

    writeFileSync(path, "{ broken");
    const broken = new Vault(path, audit);
    assert.equal(broken.resolve("S", { agentId: "a" }), undefined, "broken = empty = refuse");
  } finally {
    cleanup();
  }
});

// ── where a secret may be filled (INV-402) ────────────────────────────────────────
import { mkdtempSync as mkTmp, rmSync as rmTmp } from "node:fs";
import { tmpdir as osTmp } from "node:os";
import { join as joinPath } from "node:path";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("a secret remembers the hosts it may be typed into, across a reload", () => {
  const dir = mkTmp(joinPath(osTmp(), "agentbox-vault-domains-"));
  try {
    const vault = new Vault(joinPath(dir, "vault.json"), joinPath(dir, "audit.jsonl"));
    vault.setSecret({ id: "SHOP_PASSWORD", value: "x", grants: [], domains: ["*.shop.test", "shop.test"] });
    assert.deepEqual(vault.domainsOf("SHOP_PASSWORD"), ["*.shop.test", "shop.test"]);
    assert.deepEqual(vault.domainsOf("NOPE"), []);
    // Editing the description keeps the domains, like it keeps the value.
    vault.setSecret({ id: "SHOP_PASSWORD", description: "shop login" });
    assert.deepEqual(vault.domainsOf("SHOP_PASSWORD"), ["*.shop.test", "shop.test"]);
    const again = new Vault(joinPath(dir, "vault.json"), joinPath(dir, "audit.jsonl"));
    assert.deepEqual(again.domainsOf("SHOP_PASSWORD"), ["*.shop.test", "shop.test"]);
    assert.deepEqual(again.list()[0]?.domains, ["*.shop.test", "shop.test"]);
  } finally {
    rmTmp(dir, { recursive: true, force: true });
  }
});
