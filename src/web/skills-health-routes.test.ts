/**
 * Unit tests for Skills Health Cards & In-Place Remediation routes (INV-2780).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Skill } from "../host/skills.ts";
import { computeSkillHealth, skillsBoxOf, skillsHealthRoute, SkillsPrefsStore, type SkillsHealthDeps } from "./skills-health-routes.ts";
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
    enabled: true,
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
      enabled: true,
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
      enabled: true,
    },
  );
  assert.equal(pendingConsent.health, "pending_consent");
  assert.equal(pendingConsent.source, "org_required");
  assert.equal(pendingConsent.canConsent, true);

  const envBad = computeSkillHealth(fakeSkill({ slug: "broken", name: "Broken" }), {
    boxId: "box-1",
    connectedConnectors: new Set(),
    availableSecrets: new Set(),
    canConsent: false,
    envProblem: "installed check failed: missing jq",
    enabled: true,
  });
  assert.equal(envBad.health, "env_not_ready");
  assert.match(envBad.envReason ?? "", /missing jq/);
});

test("skillsHealthRoute serves driver/admin, refuses viewer, and persists per-member skill toggles (INV-2780)", async () => {
  const prefs = new SkillsPrefsStore(tempDir("inv2780-"));
  const adminActs: string[] = [];
  const deps: SkillsHealthDeps = {
    prefs,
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
      principalId: role === "driver" ? "alice" : "admin-1",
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

  const pause = await call("POST /api/skills/toggle", "driver", { slug: "daily-brief", enabled: false });
  assert.equal(pause.status, 200);
  assert.equal(pause.body.enabled, false);

  const after = await call("GET /api/skills/health", "driver");
  assert.equal(after.body.skills[0].enabled, false);

  const adminToggle = await call("POST /api/skills/toggle", "admin", { slug: "daily-brief", enabled: true });
  assert.equal(adminToggle.status, 200);
  assert.ok(adminActs.includes("skills.toggle"));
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
