/**
 * Unit tests for Skills Health Cards & In-Place Remediation routes (INV-2780).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { type Skill, parseSkillFile } from "../host/skills.ts";
import { starterSkillsWithEvals } from "../host/starter-skills.ts";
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

test("only unchanged local task descriptions use the short translated copy", () => {
  const options = { boxId: "one", connectedConnectors: new Set<string>(), availableSecrets: new Set<string>(), canConsent: true };
  const ops = starterSkillsWithEvals().find(item => item.slug === "ops-duty")!;
  const task = fakeSkill({ slug: ops.slug, name: ops.slug, description: parseSkillFile(ops.content).meta.description! });
  assert.equal(computeSkillHealth(task, options).defaultDescription, true);
  assert.equal(computeSkillHealth({ ...task, description: "My custom queue" }, options).defaultDescription, undefined);
  assert.equal(computeSkillHealth({ ...task, origin: "organisation" }, options).defaultDescription, undefined);
});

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

test("skills health tracks local upstream updates/revisions and Skills UI offers unified update, draft-safe agent handoff, and confirmed backup restore (INV-3410)", async () => {
  const library = new OrgSkills(tempDir("skills-health-upstream-"), { mode: () => "organisation" });
  const v1 = { "SKILL.md": "---\nname: Daily Brief\ndescription: Draft daily brief.\n---\n\nv1\n" };
  const v2 = { "SKILL.md": "---\nname: Daily Brief\ndescription: Draft daily brief.\n---\n\nv2\n" };
  const p1 = library.publish("daily-brief", v1, "p-admin", "upload", undefined, { note: "Initial" });
  assert.ok(p1.ok);
  const p2 = library.publish("daily-brief", v2, "p-admin", "upload", undefined, { note: "Added summary block" });
  assert.ok(p2.ok);

  const localStore = new Map<string, string>([
    ["/w/skills/daily-brief/SKILL.md", "---\nname: Daily Brief\ndescription: Draft daily brief.\n---\n\nv1 + custom edits\n"],
    ["/w/skills/daily-brief/.org-upstream.json", JSON.stringify({ slug: "daily-brief", version: 1, digest: p1.skill.digest, installedAt: "2026-12-22T00:00:00Z" })],
    [
      "/w/skills/.org-revisions/daily-brief.json",
      JSON.stringify({
        revisions: [{ id: "r1-abcd1234", at: "2026-12-22T00:05:00Z", actor: "agent:Ada", summary: "Merged v1", beforeDigest: "d0", beforeFiles: v1 }],
        pending: {
          revision: { id: "r2-pending1", at: "2026-12-22T00:10:00Z", actor: "agent:Ada", summary: "Pre-update backup before merging organisation v2", beforeDigest: "d1", beforeFiles: v1 },
          targetVersion: 2,
          targetDigest: p2.skill.digest,
        },
      }),
    ],
  ]);
  const boxClient = {
    listDir: async (dir: string) => {
      const prefix = `${dir}/`;
      const entries = [...localStore.keys()].filter(k => k.startsWith(prefix)).map(k => ({ name: k.slice(prefix.length), type: "file" }));
      if (!entries.length) throw new Error("ENOENT");
      return { entries };
    },
    readFile: async (path: string) => {
      const content = localStore.get(path);
      if (content === undefined) throw new Error("ENOENT");
      return { content };
    },
  };

  const serverDeps = buildServerSkillsDeps(
    {
      skills: { refresh: async () => ({ skills: [fakeSkill({ slug: "daily-brief", name: "Daily Brief", path: "/w/skills/daily-brief/SKILL.md", hasOrgUpstream: true })], problems: [] }) },
      skillsFor: () => ({ refresh: async () => ({ skills: [fakeSkill({ slug: "daily-brief", name: "Daily Brief", path: "/w/skills/daily-brief/SKILL.md", hasOrgUpstream: true })], problems: [] }) }),
    },
    { connected: () => [] },
    new CustomConnectorStore(tempDir("skills-health-up-conn-")),
    { list: () => [] },
    { library, setup: { forBox: () => [] }, mayConsent: () => true },
    { admin: false, visibleBoxIds: ["box-a"], byId: "u-ann" },
    { client: b => (b === "box-a" ? boxClient : undefined), skillsDir: () => "/w/skills" },
  );

  let body: { boxId: string; skills: Record<string, unknown>[] } = { boxId: "", skills: [] };
  await skillsHealthRoute(serverDeps, {
    route: "GET /api/skills/health",
    role: "driver",
    boxId: "box-a",
    body: async () => ({}),
    send: (_s, payload) => { body = payload as typeof body; },
    adminActRefused: () => false,
    log: () => {},
  });
  const [item] = body.skills;
  assert.equal(item!.upstreamVersion, 1);
  assert.equal(item!.upstreamStatus, "update_available");
  assert.equal(item!.localModified, true);
  assert.equal(item!.orgVersion, 2);
  assert.equal(item!.orgNote, "Added summary block");
  assert.equal((item!.lastRevision as { id: string }).id, "r2-pending1", "interrupted agent merge exposes pending pre-update revision for web undo");

  class FakeEl {
    textContent = "";
    disabled = false;
    isConnected = true;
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
  const opened: string[] = [], drafts = new Map<string, string>(), toasts: string[] = [], posted: unknown[] = [];
  let confirmed = false, prompt = "";
  let nextUpdateMode: "fast_forward" | "needs_agent" = "needs_agent";
  const ctx = vm.createContext({
    el: (_tag: string, _cls = "", text = "") => Object.assign(new FakeEl(), { textContent: text }),
    window: { confirm(text: string) { prompt = text; return confirmed; } },
    agoText: () => "2m ago",
    t: (key: string, vars?: Record<string, string>) => tr(key, "en", vars),
    render() {}, toast: (m: string) => toasts.push(m), failed() {}, openSettingsPane() {}, navigateView() {},
    boxById: (id: string) => ({ id, connected: true }),
    openChat: (id: string) => { opened.push(id); ctx.chat.agentId = id; },
    chat: { agentId: "agent-b" },
    chatTarget: () => `${ctx.chat.agentId}:main`,
    chatComposer: { get key(): string { return ctx.chatTarget(); } },
    composerHolds: (k: string) => drafts.has(k),
    setChatDraft: (k: string, v: string) => drafts.set(k, v),
    attachCount: () => 0,
    watchOnly: () => false,
    getJson: async () => ({ skills: [], problems: [] }),
    postJson: async (url: string, payload: unknown) => {
      posted.push([url, payload]);
      if (url === "/api/org-skills/update") return { ok: true, mode: nextUpdateMode, toVersion: 2 };
      return { ok: true, version: 2 };
    },
    canOperateInstallation: () => false,
    next: { view: "settings", agents: { "agent-b": { id: "agent-b", boxId: "box-b" }, "agent-a": { id: "agent-a", boxId: "box-a" } } },
    settings: { pane: "skills" },
    location: { search: "" },
  });
  vm.runInContext(NEXT_SET_SKILLS_JS, ctx);

  const card = ctx.renderSkillHealthCard(item, "box-a") as FakeEl;
  const nodes = all(card);
  const updateBtn = nodes.find(n => n.attributes["data-skill-update"] === "daily-brief");
  const undoBtn = nodes.find(n => n.attributes["data-skill-undo"] === "daily-brief");
  assert.ok(updateBtn, "unified Update button shown for newer org version");
  assert.ok(undoBtn, "one-click Undo button shown when backup revision exists");
  assert.equal(nodes.some(n => n.attributes["data-skill-overwrite"]), false, "manual overwrite button removed from primary UI");

  // With existing unsent draft on box-a's agent, agent handoff preserves it.
  drafts.set("agent-a:main", "existing unsent message");
  updateBtn.handlers.click!();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(opened, ["agent-a"], "always targets box-a's agent, never box-b's");
  assert.equal(drafts.get("agent-a:main"), "existing unsent message");
  assert.ok(toasts.some(m => /existing chat draft/i.test(m)));

  // With empty draft, agent handoff populates concise OrgSkills tool update prompt.
  drafts.delete("agent-a:main");
  updateBtn.handlers.click!();
  await new Promise(r => setImmediate(r));
  assert.match(drafts.get("agent-a:main") ?? "", /OrgSkills.*daily-brief.*version 2/i);

  // Fast-forward response updates in place without opening chat.
  nextUpdateMode = "fast_forward";
  const openedBefore = opened.length;
  updateBtn.handlers.click!();
  await new Promise(r => setImmediate(r));
  assert.equal(opened.length, openedBefore);
  assert.ok(toasts.some(m => /Updated Daily Brief to organisation version 2/i.test(m)));

  const count = posted.length;
  undoBtn.handlers.click!();
  assert.match(prompt, /Daily Brief.*backup/i);
  assert.equal(posted.length, count);
  confirmed = true;
  undoBtn.handlers.click!();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), [
    "/api/org-skills/revert",
    { box: "box-a", slug: "daily-brief", revisionId: "r2-pending1" },
  ]);

  assert.ok(toasts.some(m => /Restored Daily Brief from backup/.test(m)));
  const redo = ctx.renderSkillHealthCard({ ...item, lastRevision: { id: "redo", fromVersion: 2, at: "2026-12-22T00:00:00Z" } }, "box-a") as FakeEl;
  const restore = all(redo).find(n => n.attributes["data-skill-undo"]);
  assert.match(restore!.textContent, /v2/);
  restore!.handlers.click!();
  assert.match(prompt, /v2/);

  // Catalog section renders Install to sandbox button for uninstalled non-required org skill.
  ctx.skillsUi.catalog = { skills: [{ slug: "new-shared", name: "New Shared", description: "Helpful.", version: 1, required: false }] };
  const host = new FakeEl();
  ctx.renderOrgSharedCatalogSection(host, { boxId: "box-a", skills: [item] });
  const installBtn = all(host).find(n => n.attributes["data-org-catalog-install"] === "new-shared");
  assert.ok(installBtn);
  installBtn.handlers.click!();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(posted.at(-1))), ["/api/org-skills/install", { box: "box-a", slug: "new-shared" }]);
});

test("the duty view follows the readable Box even when two services have the same name", async () => {
  const service = fakeSkill({ slug: "build", residence: { daemon: "sh scripts/watch.sh", restart: "always" } });
  const refresh = async () => ({ skills: [service], problems: [] });
  const calls: string[] = [];
  const deps = buildServerSkillsDeps({
    skills: { refresh }, skillsFor: () => ({ refresh }),
    registry: { boxById: () => ({ kind: "attached" }) },
    boxClientById(id) {
      calls.push(id);
      return { jobs: async () => ({ jobs: [{ owner: "host:residence:build", running: true }] }) } as unknown as import("../box/client.ts").BoxClient;
    },
  }, { connected: () => [] }, { listVisible: () => [] }, { list: () => [] },
  { setup: { forBox: () => [] }, mayConsent: () => false },
  { admin: false, visibleBoxIds: ["one"], byId: "viewer" });
  assert.deepEqual(await deps.duties?.("other", [service]), []);
  let reply: { skills: { duty: { process: string; progress: string } }[] } = { skills: [] };
  for (const role of ["viewer", "driver"] as const) {
    await skillsHealthRoute(deps, {
      route: "GET /api/skills/health", role, boxId: "one",
      body: async () => ({}), send: (_, payload) => { reply = payload as typeof reply; },
      adminActRefused: () => false, log: () => {},
    });
    if (role === "viewer") assert.deepEqual(calls, []);
  }
  assert.deepEqual(calls, ["one"]);
  assert.equal(reply.skills[0]!.duty.process, "listed");
  assert.equal(reply.skills[0]!.duty.progress, "unknown");
});
