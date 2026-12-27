/**
 * The catalog is data, so the tests pin the properties that keep it from
 * rotting the way the marketplaces we read had: briefing-in-persona, frozen
 * tool names, crews that name missing people, tools that do not exist.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { catalogMembers } from "./catalog-install.ts";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AgentRegistry } from "../agents/registry.ts";
import type { BoxClient } from "../box/client.ts";
import type { BoxProvisioner } from "../box/provisioner.ts";
import { ALL_TOOLS } from "./orchestrator.ts";
import { toolAllowed } from "./scopes.ts";
import {
  CATALOG_CONNECTORS,
  CATALOG_CREWS,
  CATALOG_EXPERTS,
  catalogDataDir,
  catalogMenu,
  crewNamed,
  expertNamed,
  hubSkillSlugs,
  intersectTools,
  profilesFor,
} from "./catalog.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("catalog experts are small, distinct, and standing identity", () => {
  assert.ok(CATALOG_EXPERTS.length >= 4 && CATALOG_EXPERTS.length <= 12);
  const slugs = CATALOG_EXPERTS.map(entry => entry.slug);
  const names = CATALOG_EXPERTS.map(entry => entry.name);
  assert.equal(new Set(slugs).size, slugs.length);
  assert.equal(new Set(names).size, names.length);

  for (const entry of CATALOG_EXPERTS) {
    assert.doesNotMatch(
      entry.description,
      /\b(start by|begin by|right now|currently|today|at the moment|for now)\b/i,
      `${entry.slug} reads like a briefing`
    );
    assert.doesNotMatch(
      entry.description,
      /SendToAgent|SetTodos|SetPlan|RememberFact|CreateAgent|Delegate/,
      `${entry.slug} names a tool`
    );
    assert.ok(entry.description.length > 400, `${entry.slug} is too thin to be a role`);
    assert.ok(entry.description.length < 8_000, `${entry.slug} is paid for on every turn`);
    assert.ok(entry.skills.length >= 2, `${entry.slug} is a persona plus skills, not a one-liner`);
    assert.ok(entry.summary.length > 20 && entry.summary.length < 160);
    for (const tool of entry.tools) {
      assert.ok(ALL_TOOLS.includes(tool), `${entry.slug} offers unknown tool ${tool}`);
    }
    // A connected service is usable by every expert but the reviewer (INV-759), which reviews
    // without the means to change what it reviews.
    assert.equal(toolAllowed(entry.tools, "anyservice__anytool"), entry.slug !== "heng", `${entry.slug} and MCP services`);
    // One exception, on purpose: the Team designer (docs/39 §3) exists to build the team,
    // and stays afterwards, quiet by default (Chris, 2026-09-08). Every other expert is a
    // worker and must not be able to grow the roster.
    if (entry.slug !== "designer") {
      assert.ok(!entry.tools.includes("CreateAgent"), `${entry.slug} must not build the team`);
    }
    assert.ok(!entry.tools.includes("computer"), `${entry.slug} does not need a desktop`);
  }
});

test("catalog experts differ in what they touch", () => {
  const by = (slug: string) => CATALOG_EXPERTS.find(entry => entry.slug === slug);
  assert.match(by("lin")?.description ?? "", /diagnose/);
  assert.match(by("heng")?.description ?? "", /code-review/);
  assert.match(by("mo")?.description ?? "", /grill-me/);
  assert.match(by("jian")?.description ?? "", /khazix-writer/);
  assert.match(by("he")?.description ?? "", /xiaohongshu-note/);
  assert.match(by("jing")?.description ?? "", /short-video-script/);
  assert.match(by("xi")?.description ?? "", /minimax-xlsx/);
  assert.ok(by("lin")?.tools.includes("Delegate"));
  assert.ok(!by("mo")?.tools.includes("Delegate"));
  assert.ok(!by("heng")?.tools.includes("Delegate"));
  assert.ok(!by("jing")?.tools.includes("WebSearch"));
});

test("team templates name members that exist, without duplicating the starter team", () => {
  const starter = new Set(["Ada", "Rex", "Ops", "Vera"]);
  for (const crew of CATALOG_CREWS) {
    assert.ok(crew.members.length >= 2);
    assert.equal(new Set(crew.members).size, crew.members.length);
    const members = catalogMembers(crew.slug);
    assert.equal(members?.length, crew.members.length, `${crew.slug}: every member is a built-in agent or a folder in templates/members`);
    for (const member of members!) assert.ok(!starter.has(member.name), `${crew.slug} would clone ${member.name}`);
  }
  assert.equal(crewNamed("nope"), undefined);
  assert.equal(catalogMembers("nope"), undefined);
  assert.equal(catalogMembers("lin")?.length, 1);
  assert.equal(profilesFor("lin")?.length, 1, "CreateAgent still makes a built-in agent from its persona");
});

test("the CreateAgent menu names every slug", () => {
  const menu = catalogMenu();
  for (const entry of CATALOG_EXPERTS) assert.match(menu, new RegExp(`\\b${entry.slug}\\b`));
  for (const crew of CATALOG_CREWS) assert.match(menu, new RegExp(`\\b${crew.slug}\\b`));
});

// Through the route the New agent dialog calls, not a copy of its loop: the copy passed while
// the route forgot the team, and a crew landed under NO TEAM (INV-1680).
test("installing a crew creates each member once, on the crew's team, with catalog tools", async () => {
  const home = tempDir("agentbox-catalog-");
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  let stop: (() => void) | undefined;
  try {
    const { startWebServer } = await import("../web/server.ts");
    let base = "";
    const { memorySkillsBox } = await import("../testing/memory-skills-box.ts");
    const memory = memorySkillsBox();
    const client = new Proxy({
      health: async () => ({ ok: true, resolution: undefined, contract: undefined }),
      ...memory.box,
      writeFile: async (path: string, content: string) => ({ path, bytes_written: content.length }),
    }, { get: (target, key) => key === "then" ? undefined : key in target ? target[key as keyof typeof target] : async () => ({}) }) as unknown as BoxClient;
    const boxProvisioner = { kind: "docker", label: "fake", boxName: "agentbox-box", endpoint: async () => undefined, connect: async () => client } satisfies BoxProvisioner;
    stop = await startWebServer({ port: 0, host: "127.0.0.1", token: "catalog-fixture", useBox: true, boxProvisioner, onLog: () => {}, onReady: url => { base = url; } });
    const install = async (slug: string) => {
      const response = await fetch(`${base}/api/catalog/install`, {
        method: "POST",
        headers: { authorization: "Bearer catalog-fixture", "content-type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      assert.equal(response.status, 200);
      return (await response.json()) as { created: { name: string }[]; skipped: string[] };
    };
    const installed = (slug: string) => memory.files.has("/home/box/work/skills/" + slug + "/SKILL.md");
    assert.ok(!installed("diagnose"));
    const first = await install("ship");
    for (const skill of expertNamed("lin")!.skills) assert.ok(installed(skill), skill + " was provisioned before the expert started");
    assert.deepEqual(first.created.map(row => row.name).sort(), ["Heng", "Lin", "Mo"]);
    const agents = () => new AgentRegistry(join(home, "agents")).list();
    for (const name of ["Heng", "Lin", "Mo"]) {
      assert.deepEqual(agents().find(agent => agent.profile.name === name)?.profile.tags, ["ship"], `${name} is on the ship team`);
    }
    const lin = agents().find(agent => agent.profile.name === "Lin")!;
    assert.ok(lin.profile.tools?.includes("Delegate"));
    assert.ok(!lin.profile.tools?.includes("CreateAgent"));
    const again = await install("ship");
    assert.equal(again.created.length, 0);
    assert.equal(again.skipped.length, 3);
    const expert = CATALOG_EXPERTS.find(entry => !CATALOG_CREWS.some(crew => crew.members.includes(entry.slug)))!;
    const single = await install(expert.slug);
    const added = agents().find(agent => agent.profile.name === single.created[0]!.name)!;
    assert.deepEqual(added.profile.tags ?? [], [], "a single expert joins no team");
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
test("all built-in tool tiers include Fork and DeliverFile by default", async () => {
  const { CODE_TOOLS, DESK_TOOLS, TEAM_TOOLS, WEB_TOOLS } = await import("./catalog.ts");
  for (const [name, tier] of Object.entries({ desk: DESK_TOOLS, web: WEB_TOOLS, code: CODE_TOOLS, team: TEAM_TOOLS })) {
    assert.ok(tier.includes("Fork"), `${name} tier must include Fork`);
    assert.ok(tier.includes("DeliverFile"), `${name} tier must include DeliverFile`);
  }
});
