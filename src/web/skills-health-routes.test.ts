/**
 * Unit tests for Skills Health Cards & In-Place Remediation routes (INV-2780).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Skill } from "../host/skills.ts";
import { CustomConnectorStore } from "../host/custom-connectors.ts";
import { buildServerSkillsDeps, computeSkillHealth, skillsBoxOf, skillsHealthRoute, type SkillsHealthDeps } from "./skills-health-routes.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function fakeSkill(overrides: Partial<Skill>): Skill {
  return {
    slug: "demo",
    name: "Demo Skill",
    description: "Helps with demos",
    scope: "global",
    path: "/work/skills/demo/SKILL.md",
    helpers: [],
    ...overrides,
  };
}

test("computeSkillHealth classifies ready, missing_connector, pending_consent, and env_not_ready (INV-2780)", () => {
  const ready = computeSkillHealth(fakeSkill({ slug: "ready-one", name: "Ready" }), {
    boxId: "box-1",
    connectedConnectors: new Set(["github"]),
    availableSecrets: new Set(),
    canConsent: true,
  });
  assert.equal(ready.health, "ready");
  assert.equal(ready.source, "personal");

  const missingConn = computeSkillHealth(
    fakeSkill({ slug: "linear-sync", name: "Linear Sync", needs: { connectors: ["linear"], secrets: [] } }),
    {
      boxId: "box-1",
      connectedConnectors: new Set(["github"]),
      availableSecrets: new Set(),
      canConsent: true,
    },
  );
  assert.equal(missingConn.health, "missing_connector");
  assert.equal(missingConn.missingConnector, "linear");

  const pendingConsent = computeSkillHealth(
    fakeSkill({ slug: "org-tool", name: "Org Tool", origin: "organisation", required: true }),
    {
      boxId: "box-1",
      connectedConnectors: new Set(),
      availableSecrets: new Set(),
      pendingConsent: { slug: "org-tool", agreed: undefined, summary: "Installs CLI into $LUMENBOX_TOOLS" },
      canConsent: true,
    },
  );
  assert.equal(pendingConsent.health, "pending_consent");
  assert.equal(pendingConsent.source, "org_required");
  assert.equal(pendingConsent.canConsent, true);

  // Declined is said as declined, and can still be agreed to: not asked again as though nobody had answered (INV-2817).
  const declined = computeSkillHealth(fakeSkill({ slug: "org-tool", name: "Org Tool", origin: "organisation" }), {
    boxId: "box-1", connectedConnectors: new Set(), availableSecrets: new Set(), canConsent: true,
    pendingConsent: { slug: "org-tool", agreed: false, declined: true, summary: "Installs CLI" },
  });
  assert.deepEqual([declined.health, declined.canConsent, declined.consentBoxId], ["declined", true, "box-1"]);

  const envBad = computeSkillHealth(fakeSkill({ slug: "broken", name: "Broken" }), {
    boxId: "box-1",
    connectedConnectors: new Set(),
    availableSecrets: new Set(),
    canConsent: false,
    envProblem: "installed check failed: missing jq",
  });
  assert.equal(envBad.health, "env_not_ready");
  assert.match(envBad.envReason ?? "", /missing jq/);
});

test("skillsHealthRoute serves driver/admin, refuses viewer, and refuses a pause that would stop nothing (INV-2780, INV-2817)", async () => {
  const adminActs: string[] = [];
  const deps: SkillsHealthDeps = {
    loadSkills: async () => ({
      skills: [
        fakeSkill({ slug: "daily-brief", name: "Daily Brief" }),
        fakeSkill({ slug: "org-setup", name: "Org Setup", origin: "organisation", required: true }),
      ],
      problems: [],
    }),
    connectedConnectors: () => [],
    availableSecrets: () => [],
    pendingConsents: () => [{ slug: "org-setup", summary: "Run setup.sh" }],
    mayConsent: () => true,
  };

  async function call(route: string, role: "admin" | "driver" | "viewer" | "none", bodyObj: Record<string, unknown> = {}) {
    let reply = { status: 0, body: {} as Record<string, any> };
    const handled = await skillsHealthRoute(deps, {
      route,
      role,
      boxId: "box-alice",
      body: async () => bodyObj,
      send: (status, body) => { reply = { status, body: body as Record<string, any> }; },
      adminActRefused: act => { adminActs.push(act.act); return false; },
      log: () => {},
    });
    assert.equal(handled, true);
    return reply;
  }

  const viewer = await call("GET /api/skills/health", "viewer");
  assert.equal(viewer.status, 403);
  assert.equal(viewer.body.code, "skills-denied");

  const health = await call("GET /api/skills/health", "driver");
  assert.equal(health.status, 200);
  assert.equal(health.body.skills.length, 2);
  assert.equal(health.body.skills[0].health, "ready");
  assert.equal(health.body.skills[1].health, "pending_consent");

  // Nothing that loads skills reads a pause, so one is refused, by anyone, rather than recorded as though it stopped the skill.
  for (const role of ["driver", "admin"] as const) {
    const pause = await call("POST /api/skills/toggle", role, { slug: "daily-brief", enabled: false });
    assert.deepEqual([pause.status, pause.body.code], [400, "skills-pause-withdrawn"]);
  }
  const after = await call("GET /api/skills/health", "driver");
  assert.equal("enabled" in after.body.skills[0], false, "and no skill is shown as paused or not");
  assert.deepEqual(adminActs, []);
});

// A member whose login id is not their roster id gets their own box, and never a box they may not read (INV-2817).
test("the skills page shows the member's own box by the roster, and the default box only where it is readable", () => {
  const own = { id: "alice-box", name: "Alice", kind: "docker", members: ["alice"] }, shared = { id: "default", name: "Default", kind: "docker", members: ["bob", "carol"] };
  const boxes = [own, shared] as unknown as Parameters<typeof skillsBoxOf>[0];
  assert.equal(skillsBoxOf(boxes, "alice", "organisation", "default", "default"), "alice-box", "by the roster id, not the login id");
  assert.equal(skillsBoxOf([own] as unknown as Parameters<typeof skillsBoxOf>[0], "alice", "organisation", "default", "default"), "alice-box");
  assert.equal(skillsBoxOf([] as unknown as Parameters<typeof skillsBoxOf>[0], "web:alice@x.com", "organisation", "default", "default"), undefined, "no box of theirs and the default unreadable: nothing");
  assert.equal(skillsBoxOf([shared] as unknown as Parameters<typeof skillsBoxOf>[0], "dave", "organisation", "default", "default"), "default", "the default box where it is readable");
  assert.equal(skillsBoxOf([] as unknown as Parameters<typeof skillsBoxOf>[0], undefined, "single-machine", "home", "home"), "home", "one-person edition: the installation's box");
});

// A member signed in on the web is known to their connectors by the roster id, and by the sign-in a connector was saved under before (INV-2819).
test("the skills page counts a member's own connectors by the roster id, not the login id", () => {
  const store = new CustomConnectorStore(tempDir("skills-owner-"));
  const own = (name: string, owner: string) => store.upsert({ name, kind: "custom", source: "chat", scope: "sandbox", boxId: "box-elsewhere", ownerPrincipalId: owner,
    secretIds: [], ownedSecretIds: [], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" });
  own("mine", "u-alice"); own("mine-before", "web:alice@example.test"); own("bobs", "u-bob");
  const connected = (scope: { principalId?: string; identity?: string }) => buildServerSkillsDeps(
    { skills: { refresh: async () => ({ skills: [], problems: [] }) }, skillsFor: () => ({ refresh: async () => ({ skills: [], problems: [] }) }) },
    { connected: () => [] }, store, { list: () => [] }, { setup: { forBox: () => [] }, mayConsent: () => false },
    { admin: false, visibleBoxIds: [], byId: "u-alice", ...scope }).connectedConnectors();
  assert.deepEqual(connected({ principalId: "u-alice", identity: "web:alice@example.test" }), ["mine", "mine-before"]);
  assert.deepEqual(connected({ principalId: "web:alice@example.test" }), ["mine-before"], "the login id alone misses what is recorded by the roster id");
});
