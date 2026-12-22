/**
 * Unit tests for Skills Health Cards & In-Place Remediation routes (INV-2780).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import type { Skill } from "../host/skills.ts";
import { CustomConnectorStore } from "../host/custom-connectors.ts";
import { OrgSkills } from "../host/org-skills.ts";
import { tr } from "../i18n/messages.ts";
import { NEXT_SET_SKILLS_JS } from "./next-set-skills-ui.ts";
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

// A member is known to their connectors by the roster id alone (INV-2819). One saved under a sign-in is nobody's: the sign-in may
// be held by another person now, and today's holder is no evidence of whose it was (INV-3391).
test("the skills page counts a member's own connectors by the roster id, never through a sign-in", () => {
  const store = new CustomConnectorStore(tempDir("skills-owner-"));
  const own = (name: string, owner: string) => store.upsert({ name, kind: "custom", source: "chat", scope: "sandbox", boxId: "box-elsewhere", ownerPrincipalId: owner,
    secretIds: [], ownedSecretIds: [], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" });
  own("mine", "u-alice"); own("under-a-sign-in", "web:alice@example.test"); own("bobs", "u-bob");
  const connected = (principalId: string) => buildServerSkillsDeps(
    { skills: { refresh: async () => ({ skills: [], problems: [] }) }, skillsFor: () => ({ refresh: async () => ({ skills: [], problems: [] }) }) },
    { connected: () => [] }, store, { list: () => [] }, { setup: { forBox: () => [] }, mayConsent: () => false },
    { admin: false, visibleBoxIds: [], byId: principalId, principalId }).connectedConnectors();
  assert.deepEqual(connected("u-alice"), ["mine"]);
  assert.deepEqual(connected("u-bob"), ["bobs"], "a sign-in re-bound to Bo brings him nothing kept under it");
});

test("skills health reports organisation version metadata and real shadowing only for live org skills (INV-3395)", async () => {
  const deps: SkillsHealthDeps = {
    loadSkills: async () => ({
      skills: [
        fakeSkill({ slug: "org-notes", name: "Org Notes", origin: "organisation", required: true, shadows: "/work/skills/org-notes/SKILL.md" }),
        fakeSkill({ slug: "team-lint", name: "Team Lint", path: "/work/skills/team-lint/SKILL.md", shadows: "/work/.lumenbox/org-skills/team-lint/SKILL.md" }),
        // P2-2: withdrawn org skill still present on disk before box cleanup must NOT be flagged as shadowed.
        fakeSkill({ slug: "withdrawn-skill", name: "Withdrawn", path: "/work/skills/withdrawn-skill/SKILL.md", shadows: "/work/.lumenbox/org-skills/withdrawn-skill/SKILL.md" }),
        // Unsynced org skill (no `skill.shadows`) must NOT be flagged as local shadowing either.
        fakeSkill({ slug: "not-synced-yet", name: "Unsynced", path: "/work/skills/not-synced-yet/SKILL.md" }),
      ],
      problems: [],
    }),
    connectedConnectors: () => [],
    availableSecrets: () => [],
    pendingConsents: () => [],
    mayConsent: () => true,
    orgSkills: () => [
      { slug: "org-notes", version: 4, at: "2026-12-22T01:00:00Z", note: "Added summary rules", required: true },
      { slug: "team-lint", version: 2, at: "2026-12-22T02:00:00Z", note: "Strict mode", required: false },
      { slug: "not-synced-yet", version: 5, at: "2026-12-22T03:00:00Z", required: false },
    ],
  };
  let body: { skills: Record<string, unknown>[] } = { skills: [] };
  await skillsHealthRoute(deps, {
    route: "GET /api/skills/health",
    role: "driver",
    boxId: "box-a",
    body: async () => ({}),
    send: (_status, payload) => { body = payload as typeof body; },
    adminActRefused: () => false,
    log: () => {},
  });
  const [orgItem, localItem, withdrawnItem, unsyncedItem] = body.skills;
  assert.equal(orgItem!.orgVersion, 4);
  assert.equal(orgItem!.orgUpdatedAt, "2026-12-22T01:00:00Z");
  assert.equal(orgItem!.orgNote, "Added summary rules");
  assert.equal(orgItem!.shadowState, "org_shadows_local");
  assert.equal(localItem!.orgVersion, 2);
  assert.equal(localItem!.shadowState, "local_shadows_org");
  assert.equal(withdrawnItem!.shadowState, undefined, "withdrawn org skill is never reported as shadowed");
  assert.equal(withdrawnItem!.orgVersion, undefined);
  assert.equal(unsyncedItem!.shadowState, undefined, "unsynced org skill is never reported as shadowed");

  class FakeEl {
    textContent = "";
    dataset: Record<string, string> = {};
    attributes: Record<string, string> = {};
    classes = new Set<string>();
    classList = { add: (c: string) => { this.classes.add(c); } };
    children: FakeEl[] = [];
    handlers: Record<string, () => void> = {};
    appendChild(child: FakeEl) { this.children.push(child); }
    setAttribute(k: string, v: string) { this.attributes[k] = v; }
    addEventListener(ev: string, fn: () => void) { this.handlers[ev] = fn; }
  }
  const all = (n: FakeEl): FakeEl[] => [n, ...n.children.flatMap(all)];
  const ctx = vm.createContext({
    el: (_tag: string, _cls = "", text = "") => Object.assign(new FakeEl(), { textContent: text }),
    agoText: () => "5m ago",
    t: (key: string, vars?: Record<string, string>) => tr(key, "en", vars),
    render() {}, toast() {}, failed() {}, openSettingsPane() {}, navigateView() {},
    getJson: async () => ({}), postJson: async () => ({}), canOperateInstallation: () => false,
    next: { view: "settings" }, settings: { pane: "skills" },
  });
  vm.runInContext(NEXT_SET_SKILLS_JS, ctx);

  const orgText = all(ctx.renderSkillHealthCard(orgItem) as FakeEl).map(n => n.textContent).join(" ");
  assert.match(orgText, /Org v4/);
  assert.match(orgText, /Org updated 5m ago/);
  assert.match(orgText, /Change note: Added summary rules/);
  assert.match(orgText, /Org required overrides local copy/);

  const localText = all(ctx.renderSkillHealthCard(localItem) as FakeEl).map(n => n.textContent).join(" ");
  assert.match(localText, /Local copy overrides org v2/);
  assert.match(localText, /\/work\/skills\/team-lint\/SKILL\.md/);

  // Display-only masking: buildServerSkillsDeps masks newly vaulted secrets in orgNote and scriptSummary
  // while keeping readable install commands and leaving authorized consent enabled (`canConsent: true`).
  const held = new Map<string, string>();
  const library = new OrgSkills(tempDir("skills-health-safe-note-"), { mode: () => "organisation", held: () => held });
  const healthSecret = "skills-health-vault-secret-33445566";
  assert.ok(
    library.publish(
      "org-notes",
      { "SKILL.md": `---\nname: Org Notes\ndescription: Org notes.\ninstall: echo ${healthSecret}\ninstalled: test -x "$LUMENBOX_TOOLS/bin/n"\n---\n\nBody.\n` },
      "p-admin",
      "upload",
      undefined,
      { note: `Uses ${healthSecret}` },
    ).ok,
  );
  held.set("HEALTH_SECRET", healthSecret);
  const serverDeps = buildServerSkillsDeps(
    {
      skills: { refresh: async () => ({ skills: [fakeSkill({ slug: "org-notes", origin: "organisation" })], problems: [] }) },
      skillsFor: () => ({ refresh: async () => ({ skills: [fakeSkill({ slug: "org-notes", origin: "organisation" })], problems: [] }) }),
    },
    { connected: () => [] },
    new CustomConnectorStore(tempDir("skills-health-conn-")),
    { list: () => [] },
    { library, setup: { forBox: () => [{ slug: "org-notes", state: "waiting", lines: [`install: echo ${healthSecret}`] }] }, mayConsent: () => true },
    { admin: false, visibleBoxIds: ["box-a"], byId: "u-ann" },
  );
  let safeBody: { skills: { scriptSummary?: string; canConsent?: boolean }[] } = { skills: [] };
  await skillsHealthRoute(serverDeps, {
    route: "GET /api/skills/health",
    role: "driver",
    boxId: "box-a",
    body: async () => ({}),
    send: (_s, payload) => { safeBody = payload as typeof safeBody; },
    adminActRefused: () => false,
    log: () => {},
  });
  assert.doesNotMatch(JSON.stringify(safeBody), new RegExp(healthSecret), "GET /api/skills/health must not echo newly vaulted orgNote or setup lines");
  assert.equal(safeBody.skills[0]!.scriptSummary, "install: echo [vault:HEALTH_SECRET]");
  assert.equal(safeBody.skills[0]!.canConsent, true, "authorized member can still agree to install");
});
