/**
 * Unit & privacy boundary tests for Organisation 3-Pivot Topology Console (INV-2782).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { membershipOf } from "../box/membership.ts";
import { buildServerTopologyDeps, topologyRoute, type TopologyRouteDeps } from "./topology-routes.ts";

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
  assert.deepEqual(driver.body.machines[0].affectedMembers, []);
  assert.equal((await call("POST /api/org-topology/machine-impact", "driver", { machineId: "node-1" })).status, 403);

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
  assert.deepEqual(impact.body.affectedMembers, ["Alice", "Bob"]);
  assert.deepEqual(admin.body.machines[0].affectedMembers, impact.body.affectedMembers);
});

test("an organisation-wide grant is shared before the first person signs in, while a solo installation stays personal", () => {
  const box = { id: "local", name: "Local", members: "everyone" as const };
  const deps = buildServerTopologyDeps({ installation: () => ({ mode: "organisation" }), list: () => [] },
    { listBoxes: () => [box], list: () => [], boxOf: () => box }, () => true, false, () => []);
  const row = deps.sandboxes({admin:true})[0]!;
  assert.equal(row.kind, "team");
  assert.equal(row.everyone, true);
  assert.equal(row.state, "stopped");
  assert.equal(membershipOf(box, [], "en", true).shared, true);
  assert.equal(membershipOf(box, [{id:"owner",name:"Owner"}]).shared, undefined);
});

// Built the way the server builds it (INV-2818): a member reads their own box and no other, and is known by the roster id
// the boxes are recorded under. A box two others share is not shown to a third, name, members, agents or count.
test("a member sees only the boxes they may read, through the real builder", async () => {
  const roster = [{ id: "alice", name: "Alice", role: "driver" }, { id: "bob", name: "Bob", role: "driver" }, { id: "carol", name: "Carol", role: "driver" }];
  const boxes = [{ id: "box-deal", name: "Alice+Bob deal room", kind: "docker", members: ["alice", "bob"] }, { id: "box-carol", name: "Carol box", kind: "docker", members: ["carol"] }];
  const agents = [{ id: "a1", profile: { name: "DealBot" }, box: "box-deal" }, { id: "a2", profile: { name: "CarolBot" }, box: "box-carol" }];
  const deps = buildServerTopologyDeps({ installation: () => ({ mode: "organisation" }), list: () => roster },
    { listBoxes: () => boxes, list: () => agents, boxOf: id => ({ id: agents.find(a => a.id === id)!.box }) }, id => id === "box-carol", false, () => [{ id: "box-deal", connected: true }]);
  assert.deepEqual(deps.sandboxes({admin:true}).map(b => b.state), ["ready", "stopped"]);
  let out: { sandboxes: { name: string; ownerName: string; agentNames: string[] }[]; members: { id: string; personalSandboxes: unknown[]; teamSandboxes: unknown[] }[] } | undefined;
  await topologyRoute(deps, { route: "GET /api/org-topology", role: "driver", principalId: "carol", body: async () => ({}), send: (_status, body) => { out = body as typeof out; }, refusedAdmin: () => false });
  assert.deepEqual(out!.sandboxes.map(sb => [sb.name, sb.ownerName, sb.agentNames]), [["Carol box", "Carol", ["CarolBot"]]]);
  assert.doesNotMatch(JSON.stringify(out), /deal room|DealBot/);
  const carol = out!.members.find(member => member.id === "carol")!;
  assert.equal(carol.personalSandboxes.length, 1, "her own row has her own box");
  assert.ok(out!.members.every(member => member.teamSandboxes.length === 0));
});
