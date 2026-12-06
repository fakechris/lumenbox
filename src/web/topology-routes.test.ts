/**
 * Unit & privacy boundary tests for Organisation 3-Pivot Topology Console (INV-2782).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { topologyRoute, type TopologyRouteDeps } from "./topology-routes.ts";

test("INV-2782: Admin sees full 3-pivot topology and machine blast radius; driver sees redacted collaboration map", async () => {
  const deps: TopologyRouteDeps = {
    isOrganisation: () => true,
    members: () => [
      { id: "alice", name: "Alice", role: "driver", active: true, teams: ["engineering"] },
      { id: "bob", name: "Bob", role: "driver", active: false, teams: ["finance"] },
    ],
    sandboxes: () => [
      {
        id: "sb-alice",
        name: "Alice Private",
        kind: "personal",
        state: "ready",
        machineId: "node-1",
        machineLabel: "GPU-Node-1",
        backend: "kubernetes",
        ownerId: "alice",
        ownerName: "Alice",
        memberIds: ["alice"],
        memberNames: ["Alice"],
        agentNames: ["Ada"],
        canAccess: true,
      },
      {
        id: "sb-bob",
        name: "Bob Secret Payroll",
        kind: "personal",
        state: "handing_over",
        machineId: "node-2",
        machineLabel: "Finance-Node-2",
        backend: "kubernetes",
        ownerId: "bob",
        ownerName: "Bob",
        memberIds: ["bob"],
        memberNames: ["Bob"],
        agentNames: ["FinBot"],
        canAccess: false,
        needsHandover: true,
      },
      {
        id: "sb-team",
        name: "Engineering Shared",
        kind: "team",
        state: "ready",
        machineId: "node-1",
        machineLabel: "GPU-Node-1",
        backend: "kubernetes",
        memberIds: ["alice", "bob"],
        memberNames: ["Alice", "Bob"],
        agentNames: ["Deployer"],
        canAccess: true,
      },
    ],
    machines: () => [
      { id: "node-1", label: "GPU-Node-1", backend: "kubernetes", status: "online", imageVersion: "0.4.23" },
      { id: "node-2", label: "Finance-Node-2", backend: "kubernetes", status: "maintenance", imageVersion: "0.4.22" },
    ],
  };

  async function call(route: string, role: "admin" | "driver" | "viewer", bodyObj: Record<string, unknown> = {}) {
    let reply = { status: 0, body: {} as Record<string, any> };
    const handled = await topologyRoute(deps, {
      route,
      role,
      principalId: role === "driver" ? "alice" : "admin-1",
      body: async () => bodyObj,
      send: (status, body) => { reply = { status, body: body as Record<string, any> }; },
      refusedAdmin: () => {
        if (role !== "admin") { reply = { status: 403, body: { code: "role-needed" } }; return true; }
        return false;
      },
    });
    assert.equal(handled, true);
    return reply;
  }

  // 1. Viewer refused
  const viewer = await call("GET /api/org-topology", "viewer");
  assert.equal(viewer.status, 403);

  // 2. Driver sees redacted collaboration map: own sandbox + team sandbox + node-1 ONLY; ZERO Bob private sandbox leakage!
  const driver = await call("GET /api/org-topology", "driver");
  assert.equal(driver.status, 200);
  assert.equal(driver.body.viewMode, "collaboration_map");
  const serialized = JSON.stringify(driver.body);
  assert.equal(serialized.includes("Bob Secret Payroll"), false, "driver must never see another member's private sandbox");
  assert.equal(serialized.includes("Finance-Node-2"), false, "driver must not see unrelated private machines");
  assert.equal(driver.body.sandboxes.length, 2);
  assert.equal(driver.body.machines.length, 1);
  assert.equal(driver.body.machines[0].id, "node-1");

  // 3. Admin sees full 3-pivot view including handover sandbox & machine impact preview
  const admin = await call("GET /api/org-topology", "admin");
  assert.equal(admin.status, 200);
  assert.equal(admin.body.viewMode, "admin");
  assert.equal(admin.body.summary.sandboxCount, 3);
  assert.equal(admin.body.summary.handingOverSandboxes, 1);
  assert.equal(admin.body.summary.machineCount, 2);

  const impact = await call("POST /api/org-topology/machine-impact", "admin", { machineId: "node-1" });
  assert.equal(impact.status, 200);
  assert.equal(impact.body.affectedSandboxes.length, 2);
  assert.ok(impact.body.affectedMembers.includes("Alice"));
});
