/**
 * The built-in templates a person picks from (INV-2371): what every one of them must be before it is on the list.
 *
 * The ported templates this list replaced are kept in `legacy/` and are not on it. Each template on the list, and each
 * member of a team template, is written for this app: it reads, it says what it is in both languages, it names its
 * field of work, it brings at least one skill, its routines arrive paused with every blank declared, and it names no
 * other product and no author.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CATALOG_CREWS, type CatalogDomain, catalogDataDir, catalogMenu, expertNamed, legacyTemplatePaths, memberTemplatePath, shelfListing, shelfTemplates } from "./catalog.ts";
import { catalogMembers } from "./catalog-install.ts";
import { allowedToolsFrom, KNOWN_TOOL_NAMES } from "./skills.ts";
import { type BotTemplate, pendingOf, renderRecipe } from "./template.ts";
import { readTemplateAt, readTemplatePath } from "./template-directory.ts";
import { ROUTINE_DEFAULT_WITHHELD_TOOLS } from "./tools.ts";

const DOMAINS: readonly CatalogDomain[] = ["engineering", "media", "data", "product", "sales", "office", "security"];
const HAN = /\p{Script=Han}/u;
/** Other agent products, and the marks a ported template carries. A service an agent connects to is not one of these. */
const NOT_OURS = /\bgrok\b|\bxai\b|team bots|ported from|marketplace/i;

/** Built-in routines that declare Fork on purpose; every other one leaves it out (INV-2957). */
const FORK_ON_PURPOSE: ReadonlySet<string> = new Set();

/** The text a person or the agent reads from a template: everything but the format marker. */
function words(template: BotTemplate): string {
  const files = [...template.skills, ...template.routines].flatMap(entry => Object.values(entry.files));
  return [template.profile.name, template.profile.title ?? "", template.profile.description, ...template.memory.map(memory => memory.text), ...files].join("\n");
}

/** What holds for a template on the list and for a team template's member alike. */
function wellMade(slug: string, template: BotTemplate): void {
  assert.ok(template.skills.length > 0, `${slug}: it brings at least one skill`);
  assert.ok(template.profile.description.length >= 40 && !HAN.test(template.profile.description), `${slug}: the English line says what it does for the person`);
  assert.ok(!NOT_OURS.test(words(template)), `${slug}: no other product and no ported text: ${NOT_OURS.exec(words(template))?.[0]}`);
  // The install marks a team's member as the catalogue's own, as it does a built-in agent; no file names a person.
  assert.ok(template.meta?.createdBy === undefined || template.meta.createdBy === "lumenbox catalog", `${slug}: no author's name`);
  for (const connector of template.connectors) assert.match(connector, /^mcp:[a-z0-9][a-z0-9-]*$/, `${slug}: a connector is declared as mcp:<slug>`);
  for (const routine of template.routines) {
    const text = routine.files["SKILL.md"]!;
    const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
    assert.match(head, /^paused: true$/m, `${slug}/${routine.slug}: a routine arrives paused; a person turns it on`);
    assert.match(head, /^(schedule|trigger|listen|webhook): /m, `${slug}/${routine.slug}: it says what starts it`);
    const allowedLine = /^allowed-tools:\s*(.+)$/m.exec(head)?.[1];
    assert.ok(allowedLine !== undefined && allowedLine.trim() !== "", `${slug}/${routine.slug}: every built-in routine declares minimal allowed-tools (INV-2957)`);
    const parsed = allowedToolsFrom(allowedLine!, KNOWN_TOOL_NAMES);
    assert.deepEqual(parsed.unknown, [], `${slug}/${routine.slug}: allowed-tools contains only known tools`);
    assert.ok(parsed.tools.length > 0, `${slug}/${routine.slug}: allowed-tools names at least one tool`);
    for (const forbidden of ["Fork", "Orchestrate", "Delegate"]) {
      // The alert loop hands a long analysis to a fork on purpose (INV-3004), and says in its body that the run waits for it.
      if (forbidden === "Fork" && FORK_ON_PURPOSE.has(`${slug}/${routine.slug}`)) {
        assert.ok(parsed.tools.includes("Fork") && /not over until the fork has reported/.test(text), `${slug}/${routine.slug}: a routine that declares Fork says the run waits for it`);
        continue;
      }
      assert.ok(ROUTINE_DEFAULT_WITHHELD_TOOLS.has(forbidden) && !parsed.tools.includes(forbidden), `${slug}/${routine.slug}: built-in routine does not declare ${forbidden}`);
    }
    const blanks = [...new Set([...text.matchAll(/\{([a-z_]+)\}/g)].map(match => match[1]!))].sort();
    assert.deepEqual(routine.fillIns.map(fillIn => fillIn.id).sort(), blanks, `${slug}/${routine.slug}: every blank in the routine is declared, and nothing else`);
  }
}

test("the ported templates are kept in legacy, are not on the list, and still import by path", () => {
  const legacy = legacyTemplatePaths();
  assert.ok(legacy.length >= 55, "the ported ones; an installation may keep its own beside them");
  const listed = new Set(shelfTemplates().map(entry => entry.path));
  assert.ok(legacy.every(path => !listed.has(path)), "none of them is on the list");
  assert.ok(shelfTemplates().every(entry => !entry.path.includes("/legacy/") && !entry.path.includes("/members/")), "the list holds neither the legacy folder nor a team's members");
  // The command line reads one by its path, the way `agentbox template import <path>` does.
  const read = readTemplatePath(legacy[0]!);
  assert.ok("text" in read, "problem" in read ? read.problem : "");
});

test("every template on the list is written for this app: both languages, a field of work, a skill, paused routines with their blanks", () => {
  const raw = shelfTemplates();
  assert.ok(raw.length > 0);
  for (const entry of raw) {
    const read = readTemplateAt(entry.path);
    assert.ok("template" in read, `${entry.slug}: ${"problem" in read ? read.problem : ""}`);
    wellMade(entry.slug, read.template);
    assert.ok(entry.nameZh !== undefined && HAN.test(entry.nameZh), `${entry.slug}: a Chinese name`);
    assert.ok(!HAN.test(entry.name), `${entry.slug}: an English name`);
    assert.ok(entry.descriptionZh !== undefined && HAN.test(entry.descriptionZh), `${entry.slug}: a Chinese line`);
    assert.ok(DOMAINS.includes(entry.domain as CatalogDomain), `${entry.slug}: a field of work the list can be narrowed by, not "${entry.domain}"`);
    assert.match(entry.slug, /^[a-z0-9][a-z0-9-]*$/);
  }
  const [zh, en] = [shelfListing("zh"), shelfListing("en")];
  for (const row of zh) assert.ok(HAN.test(row.name) && HAN.test(row.description), `${row.slug}: the Chinese page reads Chinese`);
  for (const row of en) assert.ok(!HAN.test(row.name) && !HAN.test(row.description), `${row.slug}: the English page reads English`);
});

test("every team template names members that exist, in both languages, and each member that is a template is well made", () => {
  const used = new Set<string>();
  for (const crew of CATALOG_CREWS) {
    assert.ok(HAN.test(crew.name) && crew.nameEn !== undefined && !HAN.test(crew.nameEn), `${crew.slug}: a name in both languages`);
    assert.ok(HAN.test(crew.summaryZh) && !HAN.test(crew.summary), `${crew.slug}: a line in both languages`);
    assert.ok(!/小队|crew/i.test(`${crew.name} ${crew.nameEn}`), `${crew.slug}: a team template, in a person's words`);
    const members = catalogMembers(crew.slug);
    assert.ok(members !== undefined && members.length === crew.members.length && members.length >= 2, `${crew.slug}: every member is found`);
    assert.equal(new Set(members.map(member => member.name)).size, members.length, `${crew.slug}: no two members share a name`);
    for (const member of members) {
      assert.ok(member.title !== "", `${crew.slug}/${member.slug}: it says what the member does`);
      if (member.expert !== undefined) continue;
      used.add(member.slug);
      wellMade(`members/${member.slug}`, member.template);
    }
  }
  // A member's folder nobody names is a template nobody can make.
  const dir = join(catalogDataDir(), "templates", "members");
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (name.startsWith(".")) continue;
    assert.ok(memberTemplatePath(name) !== undefined, `members/${name} holds a template.json`);
    assert.ok(used.has(name), `members/${name} is on a team template`);
    assert.equal(expertNamed(name), undefined, `members/${name} does not share a slug with a built-in agent`);
    assert.ok(!readFileSync(join(dir, name, "template.json"), "utf8").includes('"createdBy"'));
  }
});

test("the CreateAgent menu offers every team template by its slug, the ones that carry routines with the rest", () => {
  const menu = catalogMenu();
  const crews = menu.indexOf("Crews (");
  assert.ok(crews >= 0);
  for (const crew of CATALOG_CREWS) assert.ok(menu.indexOf(`${crew.slug} (`, crews) > crews, `${crew.slug}: made by CreateAgent`);
  assert.doesNotMatch(menu, /adds themselves|From a template/);
});

test("the operations assistant starts with a handover alone, without a service or a running schedule", () => {
  const entry = shelfTemplates().find(item => item.slug === "operations");
  assert.ok(entry);
  const read = readTemplateAt(entry.path);
  assert.ok("template" in read);
  const { template } = read;
  assert.equal(template.profile.tools, "desk");
  assert.deepEqual(template.skills.map(skill => skill.slug), ["ops-duty"]);
  assert.deepEqual(template.routines, []);
  assert.deepEqual(pendingOf(template, []), { fillIns: [], connectors: [], bundles: [] });
  const recipe = renderRecipe(template, { self: "Robin" });
  const instructions = template.skills[0]!.files["SKILL.md"]!;
  assert.ok(instructions.length > 0 && recipe.includes(instructions.trim()));
});
