import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentRegistry } from "../agents/registry.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { organisationReader } from "./organisation-reader.ts";

useTempDirCleanup();

test("evidence is read only with the selected identity and its current grant", async () => {
  const registry = new AgentRegistry(tempDir("evidence-"));
  const entry = (handle: string) => ({ handle, secretId: handle, agentId: registry.create({ name: handle }).id });
  const a = entry("Alpha"), b = entry("Beta");
  let enabled = true, granted = true;
  const seen: string[] = [];
  const reader = (agents: typeof a[], involuteEvidenceAgentId?: string) => organisationReader(
    { involute: { url: "local", agents }, involuteEvidenceAgentId }, registry,
    { resolve: (secret, who) => { seen.push(secret, who!.agentId!); return granted ? "token" : undefined; } },
    () => enabled, async () => ({ work: {} }), () => {});
  assert.equal(reader([a, b]), undefined);
  assert.equal(reader([a, a], a.agentId), undefined);
  assert.equal(reader([b], a.agentId), undefined);
  await reader([b])!("X");
  const read = reader([a, b], b.agentId)!;
  await read("X");
  await reader([b, a], b.agentId)!("X");
  enabled = false;
  await assert.rejects(read("X"), /reader unavailable/);
  enabled = true;
  granted = false;
  await assert.rejects(read("X"), /credential unavailable/);
  assert.deepEqual(seen, Array(4).fill(["Beta", b.agentId]).flat());
});
