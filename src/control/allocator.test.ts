/**
 * One change to a tenant's box at a time, in the allocator every kind shares (INV-2848).
 *
 * The Kubernetes allocator queued allocations per tenant; the compose one did not. A box's name
 * comes from its tenant, so two allocations at once created the same container twice, the second
 * replacing the first's with its own tokens, and the store kept the tokens of whichever wrote its
 * row first: the tenant was locked out of a box that ran, until an administrator destroyed it.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type AllocatorKind, type BoxHandle, type BoxSpec, type BoxTokens, StoreBackedAllocator } from "./allocator.ts";
import { SqliteControlStore } from "./store.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

/** An allocator as the compose one places boxes: one container per tenant, named after it, replaced by a second create. */
class NamedAllocator extends StoreBackedAllocator {
  readonly kind: AllocatorKind = "compose";
  readonly containers = new Map<string, BoxTokens>();
  readonly log: string[] = [];
  creates = 0;
  protected async create(tenantId: string, _boxId: string, _spec: BoxSpec, tokens: BoxTokens) {
    this.creates += 1;
    this.log.push("create starts");
    await new Promise(resolve => setTimeout(resolve, 5)); // the pull and the start: the other request gets to run
    this.containers.set(`box-${tenantId}`, tokens);
    this.log.push("create ends");
    return { externalId: `box-${tenantId}`, boxdUrl: "http://127.0.0.1:1", uiUrl: "http://127.0.0.1:2", state: "ready" as const };
  }
  protected async stopExternal(): Promise<void> {}
  protected async destroyExternal(handle: BoxHandle): Promise<void> {
    this.log.push("destroy starts");
    await new Promise(resolve => setTimeout(resolve, 1));
    this.containers.delete(handle.externalId);
    this.log.push("destroy ends");
  }
  protected async locate(handle: BoxHandle) { return this.containers.has(handle.externalId) ? { boxdUrl: handle.boxdUrl, uiUrl: handle.uiUrl, running: true } : undefined; }
}

function fixture() {
  const dir = tempDir("agentbox-allocator-");
  const store = new SqliteControlStore({ path: join(dir, "control.db") });
  return { store, allocator: new NamedAllocator(store), cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("two allocations for one tenant at once create one box, and the box runs with the tokens the store holds", async () => {
  const { store, allocator, cleanup } = fixture();
  try {
    const acme = store.upsertTenant({ name: "acme" });
    const spec = { image: "agentbox/box:test" };
    const [first, second] = await Promise.all([allocator.allocate(acme.id, spec), allocator.allocate(acme.id, spec)]);
    assert.equal(first.id, second.id, "one box, and both callers hold it");
    assert.equal(allocator.creates, 1, "the second found the first's box instead of creating it again");
    const running = allocator.containers.get(first.externalId)!;
    assert.equal(running.box, store.readToken(first.id, "box"), "the container's token is the store's");
    assert.equal(running.ui, store.readToken(first.id, "ui"));
    assert.equal(running.box, first.tokens.box);
  } finally { cleanup(); }
});

test("two tenants are allocated side by side", async () => {
  const { store, allocator, cleanup } = fixture();
  try {
    const spec = { image: "agentbox/box:test" };
    await Promise.all([allocator.allocate(store.upsertTenant({ name: "acme" }).id, spec), allocator.allocate(store.upsertTenant({ name: "globex" }).id, spec)]);
    assert.deepEqual(allocator.log, ["create starts", "create starts", "create ends", "create ends"]);
  } finally { cleanup(); }
});

test("a removal asked for while the box is being created waits for the creation, and a failed change does not hold up the next", async () => {
  const { store, allocator, cleanup } = fixture();
  try {
    const acme = store.upsertTenant({ name: "acme" });
    const spec = { image: "agentbox/box:test" };
    const handle = await allocator.allocate(acme.id, spec);
    await allocator.destroy(handle);
    allocator.log.length = 0;
    const again = allocator.allocate(acme.id, spec);
    const removal = allocator.destroy(handle);
    await Promise.all([again, removal]);
    assert.deepEqual(allocator.log, ["create starts", "create ends", "destroy starts", "destroy ends"]);

    await assert.rejects(allocator.allocate("no-such-tenant", spec), /no such tenant/);
    await assert.rejects(allocator.allocate("no-such-tenant", spec), /no such tenant/, "the queue for that key is not stuck behind the failure");
  } finally { cleanup(); }
});
