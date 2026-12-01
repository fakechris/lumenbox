/**
 * Templates as the page needs them (INV-2370): the list says who a team template makes, and a
 * template a person was sent — as JSON text or as a zip — is read and described before anything
 * is made from it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOG_CREWS } from "../host/catalog.ts";
import { catalogMembers } from "../host/catalog-install.ts";
import { toZip } from "../host/template-directory.ts";
import { parseTemplate, type BotTemplate } from "../host/template.ts";
import { pendingOf } from "../host/template.ts";
import { connectedFor, createdReply, createdRow, shelfLists, templateDocumentOf, templatePreviewOf } from "./template-intake.ts";

const SKILL = "---\nname: Morning brief\ndescription: Writes the morning brief.\n---\n\nWrite the brief.\n";
const TEMPLATE = {
  format: "lumenbox-template/1",
  profile: { name: "Brief writer", title: "Writes briefs", description: "Writes one brief a day." },
  memory: [{ kind: "fact", text: "Briefs go out at nine." }],
  skills: [{ slug: "morning-brief", name: "Morning brief", description: "Writes the morning brief.", files: { "SKILL.md": SKILL } }],
  routines: [],
  connectors: ["feishu"],
};

test("the list says who a team template makes, by name and by what each does, in both languages; what the classic page reads is unchanged", () => {
  const { catalog, marketplace } = shelfLists("en");
  const teams = catalog.filter(row => row.kind === "crew") as { slug: string; name: string; members: readonly string[]; team: { name: string; title: string }[] }[];
  assert.deepEqual(teams.map(row => row.slug), CATALOG_CREWS.map(crew => crew.slug));
  for (const row of teams) {
    assert.deepEqual(row.team.map(member => member.name), catalogMembers(row.slug)!.map(member => member.name), `${row.slug}: every member is named`);
    assert.equal(row.team.length, row.members.length, `${row.slug}: none is missing`);
    assert.ok(row.team.every(member => member.title !== ""), `${row.slug}: and what each does`);
    assert.ok(!/小队|crew/i.test(row.name), `${row.name}: a team template is not called a crew where a person reads it`);
  }
  const ship = teams.find(row => row.slug === "ship")!;
  assert.deepEqual(ship.members, ["mo", "lin", "heng"], "the slugs the classic page counts are still there");
  const chinese = shelfLists("zh").catalog.find(row => row.slug === "ship")!, english = catalog.find(row => row.slug === "ship")!;
  assert.notEqual(chinese.summary, english.summary, "the line about it is in the reader's language");
  for (const row of marketplace) assert.equal(typeof row.name, "string");
});

test("a template a person was sent is read from JSON text, from an object, or from a zip, and described without making anything", () => {
  const text = JSON.stringify(TEMPLATE);
  assert.deepEqual(templateDocumentOf({ template: text }), { raw: text });
  assert.deepEqual(templateDocumentOf({ template: TEMPLATE }), { raw: text });
  assert.deepEqual(templateDocumentOf({}), { raw: "" }, "neither given: the caller may still have a share id");

  const parsed = parseTemplate(text);
  assert.ok(!("problem" in parsed), "problem" in parsed ? parsed.problem : "");
  const archive = toZip((parsed as { template: BotTemplate }).template).toString("base64");
  const fromArchive = templateDocumentOf({ archive });
  assert.ok("raw" in fromArchive, JSON.stringify(fromArchive));

  for (const given of [{ raw: text }, fromArchive]) {
    const preview = templatePreviewOf(given);
    assert.ok(!("problem" in preview), JSON.stringify(preview));
    assert.deepEqual([preview.name, preview.title, preview.skills, preview.routines, preview.connectors, preview.memoryCount], ["Brief writer", "Writes briefs", ["Morning brief"], [], ["feishu"], 1]);
    assert.ok(!("problem" in parseTemplate(preview.document)), "what the preview hands back is what the import then sends");
  }
});

test("what is not a template is refused with the reason, and nothing throws", () => {
  assert.deepEqual(templateDocumentOf({ archive: "not base64 !!" }), { problem: "The archive is not a zip file." });
  const notZip = templateDocumentOf({ archive: Buffer.from("just some text").toString("base64") });
  assert.ok("problem" in notZip && /zip/i.test(notZip.problem), JSON.stringify(notZip));
  assert.deepEqual(templatePreviewOf({ raw: "  " }), { problem: "Choose a template file, or paste a template." });
  const broken = templatePreviewOf({ raw: "{not json" });
  assert.ok("problem" in broken && broken.problem !== "", JSON.stringify(broken));
  assert.deepEqual(templatePreviewOf({ problem: "The archive is not a zip file." }), { problem: "The archive is not a zip file." });
});

// INV-2397: which routines do not run reached a person only if the new agent said so. The create now answers it.
test("a create answers, for each agent made, the connectors that are missing and the routines that therefore do not run", () => {
  const members = catalogMembers("sales-desk")!;
  const made = (servers: string[]) => createdReply(members.map((member, index) => {
    const pending = pendingOf(member.template, connectedFor(member.template.connectors, ["feishu"], servers));
    return createdRow(member.template, { agent: { id: `a${index}`, profile: { name: member.name } }, pending });
  }));
  const without = made([]);
  assert.deepEqual(without.created, members.map((member, index) => ({ id: `a${index}`, name: member.name })), "who was made, as before");
  assert.equal(without.waiting.length, members.length, "one entry for each agent made");
  const brief = without.waiting.find(row => row.name === "Shang")!;
  assert.deepEqual([brief.id, brief.connectors, brief.routines], ["a0", ["mcp:crm"], ["Morning sales brief"]], "the connector by name, and the routine that waits for it by name");
  for (const row of without.waiting) assert.ok(row.connectors.length > 0 || row.routines.length === 0, `${row.name}: no routine waits for nothing`);

  for (const servers of [["mcp:crm"], ["crm"]]) {
    const connected = made(servers);
    assert.deepEqual(connected.waiting.map(row => [row.connectors, row.routines]), members.map(() => [[], []]), `${servers[0]} is running: nothing is missing and nothing waits`);
  }
  assert.deepEqual(connectedFor(["mcp:crm", "feishu"], ["feishu"], []), ["browser", "feishu"], "a connector no server answers for is not counted as here");
});

test("a team template's row names the connectors its members need, each once", () => {
  for (const locale of ["en", "zh"] as const) {
    const teams = shelfLists(locale).catalog.filter(row => row.kind === "crew") as { slug: string; needs: string[] }[];
    assert.deepEqual(teams.find(row => row.slug === "sales-desk")!.needs, ["mcp:crm"], "two members need the same connector: it is said once");
    for (const row of teams) {
      const wanted = [...new Set(catalogMembers(row.slug)!.flatMap(member => member.template.connectors))];
      assert.deepEqual(row.needs, wanted, `${row.slug}: what its members need, and nothing else`);
    }
  }
});
