/**
 * The organisation skill routes (INV-2222): Admin only, every one of them; an organisation only;
 * a skill is published from an upload, a template or a box the Admin may enter; a credential is
 * refused; and the page is told which boxes hold what the library says.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { InstallationMode } from "../host/installation.ts";
import { OrgSkillSetup } from "../host/org-skill-setup.ts";
import { OrgSkillSync } from "../host/org-skill-sync.ts";
import { OrgSkills } from "../host/org-skills.ts";
import { type Role, roleAtLeast } from "../host/principals.ts";
import { localizedBody } from "./api-error.ts";
import { orgSkillRoute } from "./org-skill-routes.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const skillText = (name: string, description: string, body = "Do the thing.") => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const ROUTES = [
  "GET /api/org-skills", "GET /api/org-skills/history", "GET /api/org-skills/version", "GET /api/org-skills/offers",
  "POST /api/org-skills/publish", "POST /api/org-skills/withdraw", "POST /api/org-skills/rollback",
  "POST /api/org-skills/require", "POST /api/org-skills/sync", "POST /api/org-skills/offers/decide",
];
/** A member's own: a driver may, a viewer may not. */
const MEMBER_ROUTES = [
  "POST /api/org-skills/offer", "POST /api/org-skills/preview", "GET /api/org-skills/offers/mine", "GET /api/org-skills/box",
  "GET /api/org-skills/consents/mine", "POST /api/org-skills/consent",
  "GET /api/org-skills/catalog", "GET /api/org-skills/upstream-diff",
  "POST /api/org-skills/install", "POST /api/org-skills/update", "POST /api/org-skills/revert",
];

test("admin only on every route, an organisation only; publish from an upload, a template and a box; update, require, withdraw; a credential is refused", async () => {
  const home = tempDir("agentbox-org-skill-routes-");
  try {
    let mode: InstallationMode = "organisation";
    let role: Role = "driver";
    let body: Record<string, unknown> = {};
    const library = new OrgSkills(home, { mode: () => mode });
    // One box the Admin may enter, holding a skill of its own; the sync is asked for nothing but where boxes stand.
    const boxFiles: Record<string, string> = { "/w/skills/weekly/SKILL.md": skillText("Weekly", "Use when the week ends."), "/w/skills/weekly/scripts/run.sh": "echo week\n" };
    const box = {
      listDir: async (path: string) => {
        const names = new Map<string, string>();
        for (const key of Object.keys(boxFiles)) if (key.startsWith(`${path}/`)) names.set(key.slice(path.length + 1).split("/")[0]!, key.slice(path.length + 1).includes("/") ? "directory" : "file");
        if (names.size === 0) throw new Error("no such directory");
        return { entries: [...names].map(([name, type]) => ({ name, type })) };
      },
      readFile: async (path: string) => ({ content: boxFiles[path]! }),
      downloadFile: async (path: string) => ({ path, base64: Buffer.from(boxFiles[path]!).toString("base64") }),
    };
    const sync = new OrgSkillSync({ library, boxes: () => [{ id: "b1", name: "ann", root: "/w/.lumenbox/org-skills" }, { id: "b2", name: "bo", root: "/w/.lumenbox/org-skills" }], client: () => undefined, log: () => {} });
    // b1 is Ann's personal box, b2 Bo's: each answers only for their own, an Admin for neither.
    const owners: Record<string, string> = { b1: "p-ann", b2: "p-bo" };
    const mayConsent = (boxId: string, principalId: string) => owners[boxId] === principalId;
    const checked: string[] = [];
    const setup = new OrgSkillSetup(undefined, {
      client: () => ({ exec: async (command: string) => { checked.push(command); return { exit_code: 1 }; } }), place: () => ({ work: "/w", root: "/w/.lumenbox/org-skills", tools: "/w/.lumenbox/tools" }),
      personOpened: () => false, boxOf: () => undefined, mayConsent, log: () => {},
    });
    const refusals: string[] = [], told: string[][] = [];
    let who = "p-admin";
    const call = (route: string, params = "") => orgSkillRoute(route, {
      library, sync, setup, mayConsent, boxName: id => ({ b1: "ann", b2: "bo" })[id] ?? id, boxOwnerName: id => ({ b1: "Ann", b2: "Bo" })[id] ?? id, boxes: () => [{ id: "b1", name: "ann", work: "/w", skills: "/w/skills" }], box: id => (id === "b1" ? box : undefined), readJson: async () => body, params: new URLSearchParams(params),
      refusedAdmin: () => { if (roleAtLeast(role, "admin")) return false; refusals.push(route); return true; },
      refusedDriver: () => { if (roleAtLeast(role, "driver")) return false; refusals.push(route); return true; }, tell: (id, outcome) => { told.push([id, outcome.decision, outcome.reason ?? ""]); },
      by: () => who, nameOf: id => (id === "p-admin" ? "Chris" : id), log: () => {},
    });

    // A driver and a viewer are refused by every route, before anything is read or written.
    body = { files: { "SKILL.md": skillText("S", "Use when asked.") }, slug: "s", required: true };
    for (const who of ["driver", "viewer"] as const) {
      role = who;
      for (const route of ROUTES) assert.deepEqual(await call(route, "box=b1&slug=s"), { status: 0, body: null }, `${who}: ${route}`);
    }
    assert.equal(refusals.length, ROUTES.length * 2);
    role = "viewer";
    body = { box: "b1", skill: "weekly" };
    for (const route of MEMBER_ROUTES) assert.deepEqual(await call(route), { status: 0, body: null }, `viewer: ${route}`);
    assert.deepEqual(library.acts(), [], "nothing was written for them");
    role = "admin";
    assert.equal(await call("GET /api/org-knowledge/review"), undefined, "other routes are not this module's");

    // A personal installation has no library: every route says so.
    mode = "single-machine";
    for (const route of [...ROUTES, ...MEMBER_ROUTES]) assert.equal(((await call(route))!.body as { code: string }).code, "org-skill-personal", route);
    mode = "organisation";

    // An upload: published under its own name when none is given.
    body = { files: { "SKILL.md": skillText("DingTalk CLI", "Use when the person asks for anything in DingTalk."), "scripts/install.sh": "echo install\n" } };
    const published = (await call("POST /api/org-skills/publish"))!;
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const view = published.body as { published: string; skills: { slug: string; version: number; byName: string; source: string; required: boolean }[]; boxes: { current: number; behind: number; offline: number } };
    assert.equal(view.published, "dingtalk-cli");
    assert.deepEqual(view.skills.map(skill => [skill.slug, skill.version, skill.byName, skill.source, skill.required]), [["dingtalk-cli", 1, "Chris", "upload", false]]);
    assert.deepEqual([view.boxes.current, view.boxes.behind, view.boxes.offline], [0, 0, 2], "boxes that are down are counted as that, not as having it");
    assert.equal(((await call("POST /api/org-skills/publish"))!.body as { code: string }).code, "org-skill-unchanged");

    // The same name again with other text is an update.
    body = { slug: "dingtalk-cli", files: { "SKILL.md": skillText("DingTalk CLI", "Use when the person asks for anything in DingTalk, or to sign in.") } };
    assert.equal(((await call("POST /api/org-skills/publish"))!.body as typeof view).skills[0]!.version, 2);

    // A credential in any file is refused, and the refusal does not carry it.
    const key = `ghp_${"a1B2c3D4".repeat(5)}`;
    body = { slug: "leaky", files: { "SKILL.md": skillText("Leaky", "Use when asked."), "scripts/env.sh": `export GH=${key}\n` } };
    const leaky = (await call("POST /api/org-skills/publish"))!;
    assert.equal(leaky.status, 400);
    assert.equal((leaky.body as { code: string }).code, "org-skill-credential");
    assert.doesNotMatch(JSON.stringify(leaky.body), new RegExp(key));

    // From a box the Admin may enter: its files, under its own slug; a box they may not enter is not read.
    body = { box: "b1", skill: "weekly" };
    assert.deepEqual(((await call("GET /api/org-skills/box", "box=b1"))!.body as { skills: string[] }).skills, ["weekly"]);
    const localPreview = (await call("POST /api/org-skills/preview"))!.body as { files: Record<string, string>; digest: string };
    assert.equal(localPreview.files["scripts/run.sh"], "echo week\n");
    assert.ok(localPreview.digest);
    assert.equal(library.offers().length,0);
    assert.equal((await call("GET /api/org-skills/offers"))!.status,200);
    body = { box: "b1", skill: "weekly", digest: "old" };
    assert.equal((await call("POST /api/org-skills/offer"))!.status, 409);
    body = { box: "b1", skill: "weekly" };
    assert.equal((await call("POST /api/org-skills/publish"))!.status, 200);
    assert.deepEqual(library.filesOf(library.get("weekly")!), { "SKILL.md": boxFiles["/w/skills/weekly/SKILL.md"], "scripts/run.sh": "echo week\n" });
    assert.equal(library.get("weekly")!.source, "box:b1/weekly");
    body = { box: "b2", skill: "weekly" };
    assert.equal(((await call("POST /api/org-skills/publish"))!.body as { code: string }).code, "org-skill-box");
    body = { box: "b1", skill: "../../etc" };
    assert.equal(((await call("POST /api/org-skills/publish"))!.body as { code: string }).code, "org-skill-box");

    // From a template document: one of its skills, by slug.
    body = { skill: "expenses", template: { format: "lumenbox-template/1", profile: { name: "Finance", description: "d", role: "r" }, skills: [{ slug: "expenses", name: "Expenses", description: "Use when filing expenses.", files: { "SKILL.md": skillText("Expenses", "Use when filing expenses.") } }] } };
    const fromTemplate = (await call("POST /api/org-skills/publish"))!;
    assert.equal(fromTemplate.status, 200, JSON.stringify(fromTemplate.body));
    assert.equal(library.get("expenses")!.source, "template:Finance");
    body = {};
    assert.equal(((await call("POST /api/org-skills/publish"))!.body as { code: string }).code, "org-skill-source");

    // Required, and withdrawn; each is a line with who did it.
    body = { slug: "expenses", required: true };
    assert.equal(((await call("POST /api/org-skills/require"))!.body as typeof view).skills.find(skill => skill.slug === "expenses")!.required, true);
    body = { slug: "weekly" };
    assert.deepEqual(((await call("POST /api/org-skills/withdraw"))!.body as typeof view).skills.map(skill => skill.slug), ["dingtalk-cli", "expenses"]);
    assert.equal((await call("POST /api/org-skills/withdraw"))!.status, 404, "what is not published cannot be withdrawn");
    const history = (await call("GET /api/org-skills/history", "slug=weekly"))!.body as { acts: { act: string; byName: string }[] };
    assert.deepEqual(history.acts.map(act => [act.act, act.byName]), [["publish", "Chris"], ["withdraw", "Chris"]]);
    assert.equal((await call("POST /api/org-skills/nothing"))!.status, 404);

    // A member offers a skill from their box: held, placed nowhere, and an Admin sees exactly what they would publish.
    role = "driver"; who = "p-ann";
    boxFiles["/w/skills/standup/SKILL.md"] = skillText("Standup", "Use when the team's morning standup notes are asked for.");
    boxFiles["/w/skills/standup/scripts/collect.sh"] = "echo collect\n";
    body = { box: "b1", skill: "standup" };
    const offered = (await call("POST /api/org-skills/offer"))!;
    assert.equal(offered.status, 200, JSON.stringify(offered.body));
    const offerId = (offered.body as { offer: { id: string; state: string } }).offer.id;
    assert.equal(library.get("standup"), undefined, "an offer is not a skill until an Admin says so");
    assert.equal(((await call("POST /api/org-skills/offer"))!.body as { code: string }).code, "org-skill-unchanged", "the same offer twice is one offer");
    boxFiles["/w/skills/leaky/SKILL.md"] = skillText("Leaky", `Use when asked. ${key}`);
    body = { box: "b1", skill: "leaky" };
    assert.equal(((await call("POST /api/org-skills/offer"))!.body as { code: string }).code, "org-skill-credential", "a credential is refused at the offer, not kept for review");
    assert.deepEqual(((await call("GET /api/org-skills/offers/mine"))!.body as { offers: { slug: string; state: string }[] }).offers.map(offer => [offer.slug, offer.state]), [["standup", "waiting"]]);
    assert.deepEqual(await call("GET /api/org-skills/offers"), { status: 0, body: null }, "a member does not read the review");
    body = { id: offerId, decision: "approved" };
    assert.deepEqual(await call("POST /api/org-skills/offers/decide"), { status: 0, body: null }, "and does not decide their own offer");

    role = "admin"; who = "p-admin";
    const review = (await call("GET /api/org-skills/offers"))!.body as { offers: { id: string; byName: string; content: Record<string, string>; check: { ok: boolean }; warnings: string[]; replaces: number | null }[] };
    assert.equal(review.offers.length, 1);
    assert.deepEqual(Object.keys(review.offers[0]!.content).sort(), ["SKILL.md", "scripts/collect.sh"], "the files, as they would be published");
    assert.deepEqual([review.offers[0]!.check.ok, review.offers[0]!.replaces], [true, null]);
    body = { id: offerId, decision: "declined" };
    assert.equal(((await call("POST /api/org-skills/offers/decide"))!.body as { code: string }).code, "org-skill-invalid", "declining needs a reason: the member is told it");
    body = { id: offerId, decision: "approved" };
    assert.equal((await call("POST /api/org-skills/offers/decide"))!.status, 200);
    assert.deepEqual([library.get("standup")!.by, library.get("standup")!.version], ["p-admin", 1], "publishing is the Admin's act");
    assert.match(library.get("standup")!.source, new RegExp(`^offer:${offerId} from p-ann `));
    assert.equal((await call("POST /api/org-skills/offers/decide"))!.status, 404, "decided once");

    // Declined, with the reason the member reads.
    role = "driver"; who = "p-ann";
    boxFiles["/w/skills/standup/SKILL.md"] = skillText("Standup", "Use when the team's morning standup notes are asked for, in any language.");
    body = { box: "b1", skill: "standup" };
    const second = ((await call("POST /api/org-skills/offer"))!.body as { offer: { id: string } }).offer.id;
    role = "admin"; who = "p-admin";
    assert.equal(((await call("GET /api/org-skills/offers"))!.body as typeof review).offers[0]!.replaces, 1, "the review says it would replace version 1");
    body = { id: second, decision: "declined", reason: "the first version is the one we agreed" };
    assert.equal((await call("POST /api/org-skills/offers/decide"))!.status, 200);
    assert.equal(library.get("standup")!.version, 1, "declined: nothing was published");
    role = "driver"; who = "p-ann";
    const mine = ((await call("GET /api/org-skills/offers/mine"))!.body as { offers: { state: string; reason?: string; decidedByName?: string }[] }).offers;
    assert.deepEqual(mine.map(offer => [offer.state, offer.reason ?? "", offer.decidedByName]), [["approved", "", "Chris"], ["declined", "the first version is the one we agreed", "Chris"]]);
    assert.deepEqual(told, [["p-ann", "approved", ""], ["p-ann", "declined", "the first version is the one we agreed"]], "the member is told each outcome");
    assert.deepEqual(library.acts().filter(act => act.offer !== undefined).map(act => [act.act, act.by, act.decision ?? ""]), [
      ["offer", "p-ann", ""], ["publish", "p-admin", ""], ["decide", "p-admin", "approved"], ["offer", "p-ann", ""], ["decide", "p-admin", "declined"],
    ], "and every step is on the ledger with who took it");

    // A required skill that declares an install: each box's own person answers for it on their page; the Admin sees counts and who declined, and cannot answer for them.
    const hello = { "SKILL.md": "---\nname: Hello\ndescription: Use when asked about Hello.\ninstall: sh scripts/install.sh\ninstalled: test -x \"$LUMENBOX_TOOLS/bin/hello\"\n---\n\nbody\n", "scripts/install.sh": "echo\n" };
    role = "admin"; who = "p-admin";
    body = { files: hello };
    assert.equal((await call("POST /api/org-skills/publish"))!.status, 200);
    body = { slug: "hello", required: true };
    assert.equal((await call("POST /api/org-skills/require"))!.status, 200);
    for (const id of ["b1", "b2"]) await setup.check(id, [{ slug: "hello", setup: { install: { run: "sh scripts/install.sh", check: 'test -x "$LUMENBOX_TOOLS/bin/hello"' } }, version: 1, publishedBy: "Chris" }]);
    assert.deepEqual(checked, [], "nothing ran in either box before its person agreed");
    const consentOf = async () => ((await call("GET /api/org-skills"))!.body as { skills: { slug: string; consent?: unknown }[] }).skills.find(skill => skill.slug === "hello")!.consent;
    assert.deepEqual(await consentOf(), { agreed: 0, waiting: 2, declined: [] }, "both boxes wait for their member's agreement");
    body = { box: "b1", slug: "hello", agree: true };
    assert.equal((await call("POST /api/org-skills/consent"))!.status, 403, "an Admin does not agree for a member's personal box");
    assert.deepEqual(((await call("GET /api/org-skills/consents/mine"))!.body as { boxes: unknown[] }).boxes, [], "and has no personal box to answer for here");
    role = "driver"; who = "p-ann";
    const answerable = (await call("GET /api/org-skills/consents/mine"))!.body as { boxes: { boxId: string; skills: { slug: string; lines: string[]; state: string; version: number; publishedBy: string }[] }[] };
    assert.deepEqual(answerable.boxes.map(entry => entry.boxId), ["b1"], "Ann answers for her own box only");
    assert.deepEqual(answerable.boxes[0]!.skills.map(entry => [entry.slug, entry.state, entry.version, entry.publishedBy, entry.lines]), [["hello", "waiting", 1, "Chris", ["install: sh scripts/install.sh", 'installed: test -x "$LUMENBOX_TOOLS/bin/hello"']]], "she sees exactly what would run, who published which version");
    body = { box: "b2", slug: "hello", agree: true };
    assert.equal((await call("POST /api/org-skills/consent"))!.status, 403, "not for Bo's box");
    body = { box: "b1", slug: "hello", agree: true };
    assert.equal((await call("POST /api/org-skills/consent"))!.status, 200);
    assert.equal(checked.length, 1, "her yes ran the check in her box, and only there");
    who = "p-bo";
    body = { box: "b2", slug: "hello", agree: false };
    assert.equal((await call("POST /api/org-skills/consent"))!.status, 200);
    role = "admin"; who = "p-admin";
    assert.deepEqual(await consentOf(), { agreed: 1, waiting: 0, declined: ["Bo"] }, "who declined, by name, and nothing else is done about it");
    assert.equal(checked.length, 1, "nothing ran in Bo's box");
    // Ann's box is handed to Cy (INV-2755): her yes stands, and Cy sees it as Ann's, from before the hand-over, and may withdraw it.
    setup.handedOver("b1", { at: new Date().toISOString(), from: "p-ann", to: "p-cy" });
    owners.b1 = "p-cy"; role = "driver"; who = "p-cy";
    type Answered = { boxes: { skills: { state: string; answer?: { by: string; byName: string; beforeHandOver: boolean } }[] }[] };
    const inherited = ((await call("GET /api/org-skills/consents/mine"))!.body as Answered).boxes[0]!.skills[0]!;
    assert.equal(inherited.state, "agreed", "a hand-over does not end the yes");
    assert.deepEqual([inherited.answer?.by, inherited.answer?.byName, inherited.answer?.beforeHandOver], ["p-ann", "p-ann", true], "it is shown as the previous holder's");
    body = { box: "b1", slug: "hello", agree: false };
    await new Promise(resolve => setTimeout(resolve, 5));
    const withdrawn = ((await call("POST /api/org-skills/consent"))!.body as Answered).boxes[0]!.skills[0]!;
    assert.deepEqual([withdrawn.state, withdrawn.answer?.by, withdrawn.answer?.beforeHandOver], ["declined", "p-cy", false], "the new holder withdrew it, as theirs");

    // A private preview travels through the same review and version store as other offers.
    const draft = { format: "skill-share/1", slug: "notes", description: "Prepare notes", setup: "Select a notebook", instructions: "Write locally", schedule: "@daily",
      assets: [{ path: "assets/helper", copyFrom: "weekly/vendor/helper" }] };
    const path = "/w/skill-drafts/notes.json";
    const original = "/w/skills/weekly/vendor/helper";
    boxFiles[original] = "#!/bin/sh\r\necho ready\r\n";
    boxFiles[path] = JSON.stringify(draft);
    boxFiles["/w/skill-drafts/history.json"] = "not part of the package";
    body = { draft: true, box: "b2", skill: "notes" };
    const offer = async () => (await call("POST /api/org-skills/offer"))!;
    assert.equal((await offer()).status, 404);
    body.box = "b1";
    const preview = ((await offer()).body as { preview: { files: Record<string,string>; digest: string; relocations: Record<string,string> } }).preview;
    assert.deepEqual(Object.keys(preview.files).sort(), ["SKILL.md", "assets/helper"]);
    assert.equal(preview.files["assets/helper"], boxFiles[original]);
    assert.deepEqual({ ...preview.relocations }, { "assets/helper": "weekly/vendor/helper" });
    assert.equal(library.offers().some(o => o.slug === "notes"), false);
    body.digest = preview.digest;
    boxFiles[path] = JSON.stringify({ ...draft, instructions: "Another task" });
    assert.equal((await offer()).status, 409);
    boxFiles[path] = JSON.stringify(draft);
    boxFiles[original] = "changed after preview";
    assert.equal((await offer()).status, 409);
    boxFiles[original] = preview.files["assets/helper"]!;
    const submitted = ((await offer()).body as { offer: { id: string } }).offer;
    assert.equal(library.get("notes"), undefined);
    boxFiles[path] = "changed after submission";
    body = { id: submitted.id, decision: "approved" };
    assert.equal((await call("POST /api/org-skills/offers/decide"))!.status, 0);
    role = "admin"; who = "p-admin";
    assert.equal((await call("POST /api/org-skills/offers/decide"))!.status, 200);
    const reopened = new OrgSkills(home, { mode: () => "organisation" });
    assert.equal(reopened.get("notes")?.digest, preview.digest);
    assert.equal(reopened.filesOf(reopened.get("notes")!)!["SKILL.md"], preview.files["SKILL.md"]);
    assert.equal(reopened.filesOf(reopened.get("notes")!)!["assets/helper"], preview.files["assets/helper"]);
    role = "driver"; who = "p-bo";
    const landing = () => call("GET /api/org-skills/offers/mine", "shared=notes&digest=" + preview.digest);
    assert.equal((await landing())!.status, 200);
    assert.equal((await call("GET /api/org-skills/offers/mine", "shared=notes&digest=wrong"))!.status, 404);
    assert.ok(library.withdraw("notes", "p-admin").ok);
    assert.equal((await landing())!.status, 404);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("opaque setup checks are disclosed to the publisher and the admin reviewing an offer", async () => {
  const library = new OrgSkills(tempDir("agentbox-org-skill-routes-"), { mode: () => "organisation" });
  let role: Role = "admin";
  let body: Record<string, unknown> = {};
  const skill = (installed: string, install = "npm install -g dws") => `---\nname: DWS\ndescription: Use when asked about DingTalk.\ninstall: ${install}\ninstalled: ${installed}\n---\n\nbody\n`;
  const boxFiles: Record<string, string> = { "/w/skills/dws/SKILL.md": skill("command -v dws", "sh install.sh") };
  const box = {
    listDir: async (path: string) => ({ entries: Object.keys(boxFiles).filter(key => key.startsWith(`${path}/`)).map(key => ({ name: key.slice(path.length + 1).split("/")[0]!, type: key.slice(path.length + 1).includes("/") ? "directory" : "file" })) }),
    readFile: async (path: string) => ({ content: boxFiles[path]! }),
  };
  const sync = new OrgSkillSync({ library, boxes: () => [], client: () => undefined, log: () => {} });
  const setup = new OrgSkillSetup(undefined, { client: () => undefined, place: () => ({ work: "/w", root: "/w/.lumenbox/org-skills", tools: "/w/.lumenbox/tools" }), personOpened: () => false, boxOf: () => undefined, mayConsent: () => false, log: () => {} });
  const call = (route: string) => orgSkillRoute(route, {
    library, sync, setup, mayConsent: () => false, boxName: id => id, boxOwnerName: id => id, boxes: () => [{ id: "b1", name: "ann", skills: "/w/skills" }], box: () => box, readJson: async () => body, params: new URLSearchParams(),
    refusedAdmin: () => !roleAtLeast(role, "admin"), refusedDriver: () => !roleAtLeast(role, "driver"), tell: () => {}, by: () => (role === "admin" ? "p-admin" : "p-ann"), nameOf: id => id, log: () => {},
  });
  const said = (answer: { body: unknown } | undefined, lang: string) => (localizedBody(answer!.body, { url: `/api/org-skills?lang=${lang}`, headers: {} } as unknown as IncomingMessage) as { code: string; error: string });

  body = { files: { "SKILL.md": skill("test -x /usr/local/bin/dws") } };
  const published = await call("POST /api/org-skills/publish");
  assert.equal(published!.status, 200);
  assert.ok((published!.body as {warnings:string[]}).warnings.length);
  body = { files: { "SKILL.md": skill("command -v dws").replace("installed: command -v dws\n", "") } };
  const unpaired = await call("POST /api/org-skills/publish");
  assert.equal(said(unpaired, "en").code, "org-skill-invalid", "an install with no check is refused as it always was");
  assert.match(said(unpaired, "zh").error, /^不能发布为组织 skill：.*install: .* and installed: .* go together/);

  role = "driver";
  body = { box: "b1", skill: "dws" };
  const offered = await call("POST /api/org-skills/offer");
  assert.equal(offered!.status, 200);
  assert.ok((offered!.body as {warnings:string[]}).warnings.length);
  role = "admin";
  const offers = (await call("GET /api/org-skills/offers"))!.body as {offers:{warnings:string[]}[]};
  assert.ok(offers.offers[0]!.warnings.length);

  role = "driver";
  boxFiles["/w/skills/dws/SKILL.md"] = skill('test -x "$LUMENBOX_TOOLS/bin/dws"', "sudo npm install -g dws");
  const fixed = (await call("POST /api/org-skills/offer"))!;
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.match((fixed.body as { warnings: string[] }).warnings.join(" "), /^install: uses sudo/);
  role = "admin";
  const review = (await call("GET /api/org-skills/offers"))!.body as { offers: { warnings: string[]; setup: { install: { check: string }; programs: string[]; stateDir: string } }[] };
  const updated = review.offers.find(o => o.setup.programs.length)!;
  assert.match(updated.warnings.join(" "), /^install: uses sudo/);
  assert.deepEqual([updated.setup.programs, updated.setup.stateDir], [["$LUMENBOX_TOOLS/bin/dws"], "$LUMENBOX_TOOLS/state/dws"], "the review shows what it installs and where");
});

test("update offers expose per-file diff, changelog note, published map, and redact credential-flagged offers (INV-3393)", async () => {
  const held = new Map<string, string>();
  const library = new OrgSkills(tempDir("agentbox-org-skill-diff-"), { mode: () => "organisation", held: () => held });
  let role: Role = "admin";
  let who = "p-admin";
  let body: Record<string, unknown> = {};
  const boxFiles: Record<string, string> = {
    "/w/skills/notes/SKILL.md": "---\nname: Notes\ndescription: Use for team notes.\n---\n\nLine one.\nLine two.\n",
    "/w/skills/notes/scripts/run.sh": "echo v1\n",
  };
  const box = {
    listDir: async (path: string) => {
      const names = new Map<string, string>();
      for (const key of Object.keys(boxFiles)) if (key.startsWith(`${path}/`)) names.set(key.slice(path.length + 1).split("/")[0]!, key.slice(path.length + 1).includes("/") ? "directory" : "file");
      return { entries: [...names].map(([name, type]) => ({ name, type })) };
    },
    readFile: async (path: string) => ({ content: boxFiles[path]! }),
  };
  const sync = new OrgSkillSync({ library, boxes: () => [{ id: "b1", name: "ann", root: "/w/.lumenbox/org-skills", skills: "/w/skills" }], client: () => undefined, log: () => {} });
  const setup = new OrgSkillSetup(undefined, { client: () => undefined, place: () => ({ work: "/w", root: "/w/.lumenbox/org-skills", tools: "/w/.lumenbox/tools" }), personOpened: () => false, boxOf: () => undefined, mayConsent: () => true, log: () => {} });
  const told: { to: string; outcome: Record<string, unknown> }[] = [];
  const call = (route: string) => orgSkillRoute(route, {
    library, sync, setup, mayConsent: () => true, boxName: id => id, boxOwnerName: id => id, boxes: () => [{ id: "b1", name: "ann", skills: "/w/skills" }], box: () => box, readJson: async () => body, params: new URLSearchParams(),
    refusedAdmin: () => !roleAtLeast(role, "admin"), refusedDriver: () => !roleAtLeast(role, "driver"), tell: (to, outcome) => told.push({ to, outcome }), by: () => who, nameOf: id => id, log: () => {},
  });

  // Publish v1 with note.
  body = { box: "b1", skill: "notes", note: "Initial version" };
  assert.equal((await call("POST /api/org-skills/publish"))!.status, 200);
  assert.equal(library.get("notes")?.note, "Initial version");

  // Member sees published map in offers/mine and submits update with note.
  role = "driver"; who = "p-ann";
  const mine = (await call("GET /api/org-skills/offers/mine"))!.body as { published: Record<string, { version: number; note?: string }> };
  assert.equal(mine.published.notes?.version, 1);
  assert.equal(mine.published.notes?.note, "Initial version");

  boxFiles["/w/skills/notes/SKILL.md"] = "---\nname: Notes\ndescription: Use for team notes.\n---\n\nLine one.\nLine two updated.\n";
  boxFiles["/w/skills/notes/scripts/extra.sh"] = "echo extra\n";
  delete boxFiles["/w/skills/notes/scripts/run.sh"];
  body = { box: "b1", skill: "notes", note: "Refine step 2 and swap script" };
  const offerRes = (await call("POST /api/org-skills/offer"))!;
  assert.equal(offerRes.status, 200);

  // Admin review sees note and live per-file diff (added/removed/modified).
  role = "admin"; who = "p-admin";
  const pending = (await call("GET /api/org-skills/offers"))!.body as {
    offers: { id: string; note?: string; description: string; content: Record<string, string>; check: { ok: boolean; code?: string }; replaces: number | null; diff: { added: string[]; removed: string[]; modified: string[]; files: { path: string; patch: string }[] } | null }[];
  };
  assert.equal(pending.offers.length, 1);
  assert.equal(pending.offers[0]!.note, "Refine step 2 and swap script");
  assert.equal(pending.offers[0]!.replaces, 1);
  assert.deepEqual(pending.offers[0]!.diff?.added, ["scripts/extra.sh"]);
  assert.deepEqual(pending.offers[0]!.diff?.removed, ["scripts/run.sh"]);
  assert.deepEqual(pending.offers[0]!.diff?.modified, ["SKILL.md"]);
  assert.match(pending.offers[0]!.diff!.files.find(f => f.path === "SKILL.md")!.patch, /\+Line two updated\./);

  // P1-1: If a secret is added to Vault after an offer or publish, NO read, decide, or notification may echo it.
  const secretVal = "post-offer-vault-secret-99887766";
  role = "driver"; who = "p-ann";
  boxFiles["/w/skills/leak/SKILL.md"] = `---\nname: Leak ${secretVal}\ndescription: Contains ${secretVal}\n---\n\nBody ${secretVal}\n`;
  body = { box: "b1", skill: "leak", note: `Note with ${secretVal}` };
  const leakOfferId = ((await call("POST /api/org-skills/offer"))!.body as { offer: { id: string } }).offer.id;
  // Also publish a skill whose note, file, AND install line carry a secret before it enters Vault (P1-1 + P1-2).
  const oldSecret = "old-published-vault-secret-11223344";
  role = "admin"; who = "p-admin";
  body = {
    slug: "legacy",
    files: {
      "SKILL.md": `---\nname: Legacy\ndescription: Uses ${oldSecret}\ninstall: echo ${oldSecret}\ninstalled: test -x "$LUMENBOX_TOOLS/bin/legacy"\n---\n\nLine with ${oldSecret}\n`,
    },
    note: `Published with ${oldSecret}`,
  };
  assert.equal((await call("POST /api/org-skills/publish"))!.status, 200);
  const legacyDigest = library.get("legacy")!.digest;
  await setup.check("b1", [{ slug: "legacy", setup: { install: { run: `echo ${oldSecret}`, check: 'test -x "$LUMENBOX_TOOLS/bin/legacy"' } }, version: 1, publishedBy: "Admin" }]);

  // Now both secrets enter Vault.
  held.set("POST_OFFER_KEY", secretVal);
  held.set("OLD_PUBLISHED_KEY", oldSecret);

  const afterVault = (await call("GET /api/org-skills/offers"))!;
  assert.doesNotMatch(JSON.stringify(afterVault.body), new RegExp(secretVal), "admin offers must not echo secret");
  const flagged = (afterVault.body as typeof pending).offers.find(o => o.check.code === "credential")!;
  assert.equal(flagged.check.ok, false);
  assert.equal(flagged.note, undefined);
  assert.equal(flagged.description, "");
  assert.deepEqual(flagged.content, {});
  assert.equal(flagged.diff, null);

  // History, org-skills list (including setup.install.run!), and decline response + notification must all redact secrets.
  let params = new URLSearchParams({ slug: "leak" });
  const callWithParams = (route: string) => orgSkillRoute(route, {
    library, sync, setup, mayConsent: () => true, boxName: id => id, boxOwnerName: id => id, boxes: () => [{ id: "b1", name: "ann", skills: "/w/skills" }], box: () => box, readJson: async () => body, params,
    refusedAdmin: () => !roleAtLeast(role, "admin"), refusedDriver: () => !roleAtLeast(role, "driver"), tell: () => {}, by: () => who, nameOf: id => id, log: () => {},
  });
  assert.doesNotMatch(JSON.stringify((await callWithParams("GET /api/org-skills/history"))!.body), new RegExp(secretVal), "history acts must not echo secret");
  params = new URLSearchParams({ slug: "legacy" });
  assert.doesNotMatch(JSON.stringify((await callWithParams("GET /api/org-skills/history"))!.body), new RegExp(oldSecret), "published history must not echo secret");
  // Display-only masking: setup summary and member consent mask the vaulted secret while preserving readable install commands and consent capability!
  const orgList = (await call("GET /api/org-skills"))!;
  assert.doesNotMatch(JSON.stringify(orgList.body), new RegExp(oldSecret), "org-skills list & setup summary must not echo secret");
  const legacyEntry = (orgList.body as { skills: { slug: string; setup?: { install?: { run: string } } }[] }).skills.find(s => s.slug === "legacy")!;
  assert.match(legacyEntry.setup?.install?.run ?? "", /echo \[vault:OLD_PUBLISHED_KEY\]/, "setup summary keeps readable command with secret masked");

  body = { id: leakOfferId, decision: "declined", reason: `Remove ${secretVal} and resubmit` };
  const declinedRes = (await call("POST /api/org-skills/offers/decide"))!;
  assert.equal(declinedRes.status, 200);
  assert.doesNotMatch(JSON.stringify(declinedRes.body), new RegExp(secretVal), "decline response must not echo secret");
  assert.doesNotMatch(JSON.stringify(told.at(-1)), new RegExp(secretVal), "member notification must not echo secret");

  // Member consent masks only the secret value, keeps readable command lines, and STILL allows the authorized member to agree/install!
  role = "driver"; who = "p-ann";
  const consentsMine = (await call("GET /api/org-skills/consents/mine"))!;
  assert.doesNotMatch(JSON.stringify(consentsMine.body), new RegExp(oldSecret), "consents/mine must not echo vaulted secret");
  const maskedConsent = ((consentsMine.body as { boxes: { skills: { slug: string; lines: string[] }[] }[] }).boxes[0]!.skills.find(s => s.slug === "legacy"))!;
  assert.match(maskedConsent.lines.join("\n"), /install: echo \[vault:OLD_PUBLISHED_KEY\]/, "member consent keeps readable install line with secret masked");
  body = { box: "b1", slug: "legacy", agree: true };
  assert.equal((await call("POST /api/org-skills/consent"))!.status, 200, "authorized member can still agree to install");

  // Member's own offers list, published map, and share link must not echo either secret.
  role = "driver"; who = "p-ann";
  assert.doesNotMatch(JSON.stringify((await call("GET /api/org-skills/offers/mine"))!.body), new RegExp(`${secretVal}|${oldSecret}`), "offers/mine must not echo secrets");
  params = new URLSearchParams({ shared: "legacy", digest: legacyDigest });
  assert.doesNotMatch(JSON.stringify((await callWithParams("GET /api/org-skills/offers/mine"))!.body), new RegExp(oldSecret), "share link must not echo secret");

  // P1-2: Member submits a CLEAN v2 removing `oldSecret` from `legacy`: Diff hides old secret, and Admin can STILL approve v2!
  boxFiles["/w/skills/legacy/SKILL.md"] = "---\nname: Legacy\ndescription: Clean replacement.\n---\n\nCleaned body without secret.\n";
  body = { box: "b1", skill: "legacy", note: "Remove hardcoded value" };
  const cleanOfferId = ((await call("POST /api/org-skills/offer"))!.body as { offer: { id: string } }).offer.id;
  role = "admin"; who = "p-admin";
  const cleanReview = (await call("GET /api/org-skills/offers"))!;
  assert.doesNotMatch(JSON.stringify(cleanReview.body), new RegExp(oldSecret), "diff of clean v2 vs leaky v1 must redact old secret");
  const cleanEntry = (cleanReview.body as typeof pending).offers.find(o => o.id === cleanOfferId)!;
  assert.equal(cleanEntry.check.ok, true, "clean replacement remains approvable");
  assert.match(cleanEntry.diff!.files[0]!.patch, /Redacted/);
  body = { id: cleanOfferId, decision: "approved" };
  assert.equal((await call("POST /api/org-skills/offers/decide"))!.status, 200, "Admin can approve clean v2");
});

test("version lookup, forward rollback, and adminAct audit with resulting after-version and source from-version (INV-3394)", async () => {
  const held = new Map<string, string>([["API_KEY", "vault-route-secret-1234567890"]]);
  const library = new OrgSkills(tempDir("agentbox-org-skill-rollback-"), { mode: () => "organisation", held: () => held });
  let role: Role = "admin";
  let body: Record<string, unknown> = {};
  let params = new URLSearchParams();
  let failAudit = false;
  const audited: Record<string, unknown>[] = [];
  const sync = new OrgSkillSync({ library, boxes: () => [], client: () => undefined, log: () => {} });
  const setup = new OrgSkillSetup(undefined, { client: () => undefined, place: () => ({ work: "/w", root: "/w/.lumenbox/org-skills", tools: "/w/.lumenbox/tools" }), personOpened: () => false, boxOf: () => undefined, mayConsent: () => false, log: () => {} });
  const call = (route: string) => orgSkillRoute(route, {
    library, sync, setup, mayConsent: () => false, boxName: id => id, boxOwnerName: id => id, boxes: () => [], box: () => undefined, readJson: async () => body, params,
    refusedAdmin: () => !roleAtLeast(role, "admin"), refusedDriver: () => !roleAtLeast(role, "driver"), tell: () => {}, by: () => "p-admin", nameOf: id => `Name(${id})`, log: () => {},
    record: entry => {
      if (failAudit) throw new Error("disk full");
      audited.push(entry as unknown as Record<string, unknown>);
    },
  });

  const v1 = { "SKILL.md": skillText("Notes", "Team notes v1.") };
  const v2 = { "SKILL.md": skillText("Notes", "Team notes v2.") };
  assert.ok(library.publish("notes", v1, "p-admin", "upload", undefined, { note: "v1" }).ok);
  assert.ok(library.publish("notes", v2, "p-admin", "upload", undefined, { note: "v2" }).ok);

  params = new URLSearchParams({ slug: "notes" });
  const history = (await call("GET /api/org-skills/history"))!;
  assert.equal(history.status, 200);
  assert.equal((history.body as { versions: { version: number; byName: string }[] }).versions.length, 2);

  params = new URLSearchParams({ slug: "notes", version: "1" });
  const snap = (await call("GET /api/org-skills/version"))!;
  assert.equal(snap.status, 200);
  assert.deepEqual((snap.body as { files: Record<string, string> }).files, v1);

  // Credential in rollback reason is refused before writing audit ledger.
  params = new URLSearchParams();
  body = { slug: "notes", version: 1, reason: "Uses vault-route-secret-1234567890" };
  const credRefused = (await call("POST /api/org-skills/rollback"))!;
  assert.equal(credRefused.status, 400);
  assert.equal((credRefused.body as { code: string }).code, "org-skill-credential");
  assert.equal(audited.length, 0);

  // Admin audit failure prevents rollback mutation (503).
  failAudit = true;
  body = { slug: "notes", version: 1, reason: "Safe reason" };
  assert.equal((await call("POST /api/org-skills/rollback"))!.status, 503);
  assert.equal(library.get("notes")?.version, 2);
  failAudit = false;

  // P2-1 & P3: Successful rollback advances v2 -> v3 and records before: "v2", after: "v3", fromVersion: "v1" in administration ledger.
  const okRb = (await call("POST /api/org-skills/rollback"))!;
  assert.equal(okRb.status, 200);
  assert.equal((okRb.body as { version: number; fromVersion: number }).version, 3);
  assert.equal((okRb.body as { version: number; fromVersion: number }).fromVersion, 1);
  assert.equal(audited.length, 1);
  assert.deepEqual(audited[0], {
    act: "org-skill.rollback",
    subject: "notes",
    before: "v2",
    after: "v3",
    fromVersion: "v1",
    reason: "Safe reason",
  });

  // P1-1: Historical versions and version-file lookup also redact/refuse secrets added to Vault later.
  const histSecret = "hist-vault-secret-55667788";
  assert.ok(library.publish("notes", { "SKILL.md": skillText("Notes", `Has ${histSecret}`) }, "p-admin", "upload", undefined, { note: `Note ${histSecret}` }).ok);
  held.set("HIST_SECRET", histSecret);
  params = new URLSearchParams({ slug: "notes" });
  assert.doesNotMatch(JSON.stringify((await call("GET /api/org-skills/history"))!.body), new RegExp(histSecret), "history versions must not echo newly vaulted secret");
  params = new URLSearchParams({ slug: "notes", version: "4" });
  const credSnap = (await call("GET /api/org-skills/version"))!;
  assert.equal(credSnap.status, 400);
  assert.equal((credSnap.body as { code: string }).code, "org-skill-credential");
  assert.doesNotMatch(JSON.stringify(credSnap.body), new RegExp(histSecret));

  // Non-admin cannot access version or rollback.
  role = "driver";
  params = new URLSearchParams({ slug: "notes", version: "1" });
  assert.equal((await call("GET /api/org-skills/version"))!.status, 0);
  assert.equal((await call("POST /api/org-skills/rollback"))!.status, 0);
});

test("superseded share links guide members to the latest version without leaking drafts, withdrawn skills, or vaulted credentials (INV-3395)", async () => {
  const held = new Map<string, string>();
  const library = new OrgSkills(tempDir("agentbox-org-skill-superseded-"), { mode: () => "organisation", held: () => held });
  let params = new URLSearchParams();
  const sync = new OrgSkillSync({ library, boxes: () => [], client: () => undefined, log: () => {} });
  const setup = new OrgSkillSetup(undefined, { client: () => undefined, place: () => ({ work: "/w", root: "/w/.lumenbox/org-skills", tools: "/w/.lumenbox/tools" }), personOpened: () => false, boxOf: () => undefined, mayConsent: () => false, log: () => {} });
  const call = (route: string) => orgSkillRoute(route, {
    library, sync, setup, mayConsent: () => false, boxName: id => id, boxOwnerName: id => id, boxes: () => [], box: () => undefined, readJson: async () => ({}), params,
    refusedAdmin: () => true, refusedDriver: () => false, tell: () => {}, by: () => "p-member", nameOf: id => id, log: () => {},
  });

  const p1 = library.publish("notes", { "SKILL.md": skillText("Notes", "v1 description.") }, "p-admin", "upload", undefined, { note: "Initial" });
  assert.ok(p1.ok);
  const v1Digest = p1.skill.digest;
  const p2 = library.publish("notes", { "SKILL.md": skillText("Notes", "v2 description.") }, "p-admin", "upload", undefined, { note: "Added checklist" });
  assert.ok(p2.ok);
  const v2Digest = p2.skill.digest;
  const draftOffer = library.offer("notes", { "SKILL.md": skillText("Notes", "unpublished draft.") }, "p-ann", "box:b1/notes");
  assert.ok(draftOffer.ok);

  params = new URLSearchParams({ shared: "notes", digest: v1Digest });
  const oldLink = (await call("GET /api/org-skills/offers/mine"))!;
  assert.equal(oldLink.status, 200);
  const body = oldLink.body as { status: string; superseded: { version: number; digest: string }; shared: { version: number; digest: string; note?: string } };
  assert.equal(body.status, "superseded");
  assert.deepEqual(body.superseded, { version: 1, digest: v1Digest });
  assert.equal(body.shared.version, 2);
  assert.equal(body.shared.digest, v2Digest);
  assert.equal(body.shared.note, "Added checklist");

  // P1-1: If a value in the current version's note later enters Vault, the superseded share link must NOT echo it.
  const shareSecret = "superseded-share-secret-77889900";
  assert.ok(library.publish("notes", { "SKILL.md": skillText("Notes", `v3 desc ${shareSecret}`) }, "p-admin", "upload", undefined, { note: `Release ${shareSecret}` }).ok);
  held.set("SHARE_SECRET", shareSecret);
  params = new URLSearchParams({ shared: "notes", digest: v1Digest });
  const safeSuperseded = (await call("GET /api/org-skills/offers/mine"))!;
  assert.equal(safeSuperseded.status, 200);
  assert.doesNotMatch(JSON.stringify(safeSuperseded.body), new RegExp(shareSecret), "superseded share link must redact newly vaulted note/description");

  // Unpublished draft digest must 404.
  params = new URLSearchParams({ shared: "notes", digest: draftOffer.offer.digest });
  assert.equal((await call("GET /api/org-skills/offers/mine"))!.status, 404);

  // Rollback creates v4 (matching v1 digest), so v2 link resolves as superseded pointing to v4.
  assert.ok(library.rollback("notes", 1, "p-admin", "Revert to v1").ok);
  params = new URLSearchParams({ shared: "notes", digest: v2Digest });
  const v2AfterRb = (await call("GET /api/org-skills/offers/mine"))!;
  assert.equal(v2AfterRb.status, 200);
  assert.equal((v2AfterRb.body as { shared: { version: number } }).shared.version, 4);

  // Withdrawn skill returns 404.
  assert.ok(library.withdraw("notes", "p-admin").ok);
  assert.equal((await call("GET /api/org-skills/offers/mine"))!.status, 404);
});

test("catalog, local install, smart update (fast-forward vs agent handoff), revert, setup check, and redacted 3-way diff enforce box permissions (INV-3410)", async () => {
  const held = new Map<string, string>();
  const rootDir = tempDir("agentbox-org-skill-install-route-");
  const library = new OrgSkills(rootDir, { mode: () => "organisation", held: () => held });
  const makeDiskBox = (boxId: string) => {
    const base = join(rootDir, `box-${boxId}`);
    mkdirSync(base, { recursive: true });
    const at = (p: string) => join(base, p.slice("/w".length));
    return {
      base,
      listDir: async (dir: string) => ({
        entries: readdirSync(at(dir)).map(name => {
          const info = lstatSync(join(at(dir), name));
          return { name, type: info.isSymbolicLink() ? "symlink" : info.isDirectory() ? "directory" : "file" };
        }),
      }),
      readFile: async (p: string) => ({ content: readFileSync(at(p), "utf8") }),
      writeFile: async (p: string, content: string) => {
        mkdirSync(dirname(at(p)), { recursive: true });
        writeFileSync(at(p), content);
      },
      exec: async (cmd: string) => {
        try {
          execSync(cmd.replaceAll("/w", base), { stdio: "pipe", shell: "/bin/sh" });
          return { exit_code: 0, stderr: "" };
        } catch (err) {
          return { exit_code: 1, stderr: String((err as { stderr?: Buffer }).stderr ?? err) };
        }
      },
    };
  };
  const b1 = makeDiskBox("b1");
  const b2 = makeDiskBox("b2");
  const boxesMap = new Map([["b1", b1], ["b2", b2]]);
  const checkedBoxes: string[] = [];
  const refreshed: string[] = [];
  let role: "admin" | "driver" | "viewer" = "driver";
  const allowedBoxes = [{ id: "b1", name: "AnnBox", work: "/w", skills: "/w/skills" }];
  let body: Record<string, unknown> = {};
  let params = new URLSearchParams();
  const sync = new OrgSkillSync({ library, boxes: () => [], client: () => undefined, log: () => {} });
  const setup = new OrgSkillSetup(undefined, { client: () => undefined, place: () => ({ work: "/w", root: "/w/.lumenbox/org-skills", tools: "/w/.lumenbox/tools" }), personOpened: () => false, boxOf: () => undefined, mayConsent: () => false, log: () => {} });
  const call = (route: string) => orgSkillRoute(route, {
    library, sync, setup, mayConsent: () => false, boxName: id => id, boxOwnerName: id => id,
    boxes: () => allowedBoxes, box: id => boxesMap.get(id),
    check: async id => { checkedBoxes.push(id); },
    refreshSkills: id => { refreshed.push(id); },
    readJson: async () => body, params,
    refusedAdmin: () => role !== "admin", refusedDriver: () => role === "viewer",
    tell: () => {}, by: () => "p-ann", nameOf: id => id, log: () => {},
  });

  const v1 = { "SKILL.md": skillText("Brief", "Draft brief.", "Step 1: gather.") };
  const v2 = { "SKILL.md": skillText("Brief", "Draft brief.", "Step 1: gather.\nStep 2: summarize.") };
  const secretVal = "synthetic-later-vault-value-55443322";
  const v3 = { "SKILL.md": skillText("Brief", "Draft brief.", `Step 1: gather.\nStep 2: use ${secretVal}.`) };
  assert.ok(library.publish("brief", v1, "p-admin", "upload", undefined, { note: "Initial" }).ok);
  assert.ok(library.publish("req-skill", { "SKILL.md": skillText("Req", "Required skill.") }, "p-admin", "upload").ok);
  assert.ok(library.require("req-skill", true, "p-admin").ok);

  // Viewer is refused; driver reads catalog.
  role = "viewer";
  assert.deepEqual(await call("GET /api/org-skills/catalog"), { status: 0, body: null });
  role = "driver";
  const cat = (await call("GET /api/org-skills/catalog"))!;
  assert.equal(cat.status, 200);
  assert.deepEqual((cat.body as { skills: { slug: string; required: boolean }[] }).skills.map(s => [s.slug, s.required]), [["brief", false], ["req-skill", true]]);

  // Unauthorized box is refused with 404; required skill cannot be locally installed (400).
  body = { box: "b2", slug: "brief" };
  assert.equal((await call("POST /api/org-skills/install"))!.status, 404);
  assert.equal((await call("POST /api/org-skills/update"))!.status, 404);
  assert.equal((await call("POST /api/org-skills/revert"))!.status, 404);
  body = { box: "b1", slug: "req-skill" };
  assert.equal((await call("POST /api/org-skills/install"))!.status, 400);

  // Clean install into b1 writes writable local files + `.org-upstream.json` and runs `check(b1)` (P2-1).
  body = { box: "b1", slug: "brief" };
  const inst = (await call("POST /api/org-skills/install"))!;
  assert.equal(inst.status, 200, JSON.stringify(inst.body));
  assert.deepEqual(checkedBoxes, ["b1"], "web install invokes full checkBox setup check");
  assert.deepEqual(refreshed, [], "check takes precedence over plain refreshSkills");
  assert.equal(((await call("GET /api/org-skills/box"))!.body as { code: string }).code, "org-skill-box");
  params = new URLSearchParams({ box: "b1" });
  assert.deepEqual(((await call("GET /api/org-skills/box"))!.body as { skills: string[] }).skills, ["brief"]);

  // Unmodified local copy fast-forwards cleanly on POST /api/org-skills/update, preserves `.local-config`, and runs `check(b1)`.
  await b1.writeFile("/w/skills/brief/.local-config", "keep=1\n");
  assert.ok(library.publish("brief", v2, "p-admin", "upload", undefined, { note: "Added summary" }).ok);
  body = { box: "b1", slug: "brief" };
  const ff = (await call("POST /api/org-skills/update"))!;
  assert.equal(ff.status, 200, JSON.stringify(ff.body));
  const ffBody = ff.body as { mode: string; toVersion: number; revisionId: string };
  assert.equal(ffBody.mode, "fast_forward");
  assert.equal(ffBody.toVersion, 2);
  assert.ok(ffBody.revisionId);
  assert.deepEqual(checkedBoxes, ["b1", "b1"]);
  assert.match((await b1.readFile("/w/skills/brief/SKILL.md")).content, /Step 2: summarize/);
  assert.equal((await b1.readFile("/w/skills/brief/.local-config")).content, "keep=1\n");
  params = new URLSearchParams({ box: "b1" });
  assert.deepEqual(((await call("GET /api/org-skills/box"))!.body as { skills: string[] }).skills, ["brief"], ".org-revisions directory hidden from box skill listing");

  // One-click revert restores v1 and runs `check(b1)`!
  body = { box: "b1", slug: "brief", revisionId: ffBody.revisionId };
  const rev = (await call("POST /api/org-skills/revert"))!;
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.equal((rev.body as { restoredVersion: number }).restoredVersion, 1);
  assert.equal((await b1.readFile("/w/skills/brief/SKILL.md")).content, v1["SKILL.md"]);
  assert.deepEqual(checkedBoxes, ["b1", "b1", "b1"]);

  // Local evolution + org v3 publish (with value later vaulted): POST /api/org-skills/update hands off to agent (`needs_agent`) without overwriting.
  await b1.writeFile("/w/skills/brief/SKILL.md", skillText("Brief", "Draft brief.", "Step 1: my custom step."));
  assert.ok(library.publish("brief", v3, "p-admin", "upload", undefined, { note: `Added ${secretVal}` }).ok);
  held.set("DIFF_SECRET", secretVal);

  body = { box: "b1", slug: "brief" };
  const conflict = (await call("POST /api/org-skills/install"))!;
  assert.equal(conflict.status, 409);
  assert.equal((conflict.body as { code: string }).code, "org-skill-install-conflict");

  const handoff = (await call("POST /api/org-skills/update"))!;
  assert.equal(handoff.status, 200);
  assert.equal((handoff.body as { mode: string }).mode, "needs_agent");
  assert.match((await b1.readFile("/w/skills/brief/SKILL.md")).content, /my custom step/, "evolved local copy is never overwritten");

  // `GET /api/org-skills/upstream-diff` returns 3-way diffs & revisions without echoing newly vaulted secrets.
  params = new URLSearchParams({ box: "b1", slug: "brief" });
  const diffRes = (await call("GET /api/org-skills/upstream-diff"))!;
  assert.equal(diffRes.status, 200);
  const diffBody = diffRes.body as { status: string; orgVersion: number; installedVersion: number; localModified: boolean; upstreamDiff: { files: unknown[] }; revisions: unknown[] };
  assert.equal(diffBody.status, "update_available");
  assert.equal(diffBody.orgVersion, 3);
  assert.equal(diffBody.installedVersion, 1);
  assert.equal(diffBody.localModified, true);
  assert.ok(diffBody.upstreamDiff.files.length > 0);
  assert.ok(diffBody.revisions.length > 0);
  assert.doesNotMatch(JSON.stringify(diffRes.body), new RegExp(secretVal), "upstream-diff must redact newly vaulted secrets");
});
