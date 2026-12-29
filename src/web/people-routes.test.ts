/**
 * Managing people from the Team settings (INV-2053, INV-2054, INV-2056, INV-2057): the roster always
 * keeps an admin, the People list says how each person signs in and when they were last active, a code
 * says who it is for and lasts as long as it says, and a person's own code brings back the same person.
 */
import { enableTestInvites } from "../testing/invite-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startWebServer } from "./server.ts";
import { saveConfig } from "../config.ts";
import { Principals } from "../host/principals.ts";
import { inviteMinutes, leavesNoAdmin, peopleRoute } from "./people-routes.ts";
import { sessionCookie, sessionKey } from "./session.ts";
import { InviteStore } from "./invite-store.ts";
import { SESSION_MAX_AGE_SECONDS } from "./session.ts";

import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const PORT = 7964;
const BASE = `http://127.0.0.1:${PORT}`;
const ui = { "content-type": "application/json", authorization: "Bearer t0k" };

interface Row { id: string; name: string; role: string; identities: string[]; doors: { door: string }[]; lastActive?: string; boxes: { quota: number | null; held: number }; lastAdmin: boolean }
interface Code { code: string; role: string; expiresAt: number; note?: string; principalId?: string; name?: string }

const post = (path: string, body: unknown, headers: Record<string, string> = ui) => fetch(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
const people = async () => (await (await fetch(`${BASE}/api/people`, { headers: ui })).json()) as { people: Row[]; invites: Code[] };
const login = async (code: string, name: string) => {
  const response = await post("/api/login", { code, name }, { "content-type": "application/json" });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ");
};

test("the roster keeps an admin; a code says who it is for; a person's own code brings back the same person", async t => {
  const home = tempDir("agentbox-people-");
  enableTestInvites(home);
  const previous = process.env.AGENTBOX_HOME;
  const previousPublicUrl = process.env.AGENTBOX_PUBLIC_URL;
  process.env.AGENTBOX_HOME = home;
  process.env.AGENTBOX_PUBLIC_URL = "https://people.example";
  let stop: (() => void) | undefined;
  try {
    stop = await startWebServer({
      port: PORT, host: "127.0.0.1", token: "t0k", useBox: false, onLog: () => {},
      diskStatfs: () => ({ bsize: 4096, blocks: 1000, bfree: 140, bavail: 140 }), // the home's volume 86% full (INV-2338)
      loginFetch: async input => String(input).endsWith("oauth/token")
        ? Response.json({ access_token: "fixture" })
        : Response.json({ code: 0, data: { open_id: "ou_ada", name: "Ada" } }),
    });

    // INV-2056: the note and the chosen lifetime travel with the code, and the live list shows both.
    const before = Date.now();
    const forAda = (await (await post("/api/channels/invite", { role: "admin", note: "Ada, finance", minutes: 60 })).json()) as Code;
    assert.equal(forAda.role, "admin");
    assert.equal(forAda.note, "Ada, finance");
    assert.equal(forAda.code.length, 16);
    assert.ok(!("link" in forAda), "no administrator credential in a URL");
    assert.ok(forAda.expiresAt >= before + 15 * 60_000 && forAda.expiresAt <= Date.now() + 15 * 60_000);
    const listed = (await people()).invites.find(invite => invite.note === forAda.note);
    assert.equal(listed?.code, undefined, "an admin code is shown only at creation");
    assert.equal(listed?.note, "Ada, finance");
    assert.equal(listed?.role, "admin");
    const forBob = (await (await post("/api/channels/invite", { role: "viewer" })).json()) as Code;
    assert.ok(forBob.expiresAt <= Date.now() + 15 * 60_000, "no lifetime asked for is the fifteen minutes it always was");

    const beforeAdaLogin = Date.now();
    const adaCookie = await login(forAda.code, "Ada");
    const bobCookie = await login(forBob.code, "Bob");
    const bobHeaders = { "content-type": "application/json", cookie: bobCookie };
    assert.equal((await fetch(`${BASE}/api/me`, { headers: bobHeaders })).status, 200);

    // INV-2054: each row says how the person signs in, when they last did something, and their boxes.
    let rows = (await people()).people;
    const ada = rows.find(row => row.name === "Ada")!, bob = rows.find(row => row.name === "Bob")!;
    const adaIdentity = ada.identities[0]!;
    // INV-3418: who joins by a code is kept under an id of the roster's making, never their sign-in or their name.
    for (const person of [ada, bob]) assert.ok(/^p-[\w-]{12}$/.test(person.id) && !person.identities.includes(person.id) && person.id !== person.name, `${person.name} is kept under ${person.id}`);
    const adaExpiry = new Principals().browserSignInExpiresAt(ada.id, adaIdentity);
    const sessionLifetime = SESSION_MAX_AGE_SECONDS * 1_000;
    assert.ok(adaExpiry !== undefined && adaExpiry >= beforeAdaLogin + sessionLifetime && adaExpiry <= Date.now() + sessionLifetime);
    assert.deepEqual(bob.doors.map(door => door.door), ["web"]);
    assert.equal(bob.lastActive, undefined);
    assert.deepEqual(Object.keys(bob.boxes).sort(), ["held", "quota"]);
    assert.equal(ada.lastAdmin, true, "Ada is the one admin");
    appendFileSync(join(home, "messages.jsonl"), `${JSON.stringify({ identity: bob.identities[0], receivedAt: "2026-11-23T10:00:00.000Z" })}\n`);
    assert.equal((await people()).people.find(row => row.id === bob.id)?.lastActive, "2026-11-23T10:00:00.000Z");

    // INV-2053: neither removing nor demoting the last admin is taken, whichever way it is sent.
    const removeAda = await post("/api/principals/remove", { principalId: ada.id });
    assert.equal(removeAda.status, 409);
    const demoted = rows.map(row => ({ ...row, role: row.id === ada.id ? "viewer" : row.role }));
    assert.equal((await post("/api/principals", { principals: demoted })).status, 409);
    assert.equal((await post("/api/principals", { principals: rows.filter(row => row.id !== ada.id) })).status, 409);
    assert.equal((await post("/api/principals/logout", { principalId: ada.id })).status, 409, "nor signing her out everywhere: nobody could let her back in (INV-2082)");
    assert.equal((await people()).people.find(row => row.id === ada.id)?.role, "admin");

    // INV-2057: Bob's own code links a second sign-in to the same Bob; it creates nobody.
    const bobAgain = (await (await post("/api/channels/invite", { principalId: bob.id })).json()) as Code;
    assert.equal(bobAgain.principalId, bob.id);
    assert.equal(bobAgain.name, "Bob");
    assert.equal(bobAgain.role, "viewer", "a person's code carries their role, not the form's");
    const laptop = await login(bobAgain.code, "Bob on the laptop");
    rows = (await people()).people;
    assert.equal(rows.length, 2);
    assert.equal(rows.find(row => row.id === bob.id)?.identities.length, 2);
    assert.equal((await post("/api/channels/invite", { principalId: "nobody" })).status, 404);
    const revoke = "/api/principals/revoke-sign-in";
    const laptopIdentity = rows.find(row => row.id === bob.id)!.identities.find(identity => !bob.identities.includes(identity))!;
    const revocation = { principalId: bob.id, identity: laptopIdentity };
    const roster = new Principals();
    const originalRoster = roster.list();
    let authorityChecks = 0;
    const pendingRevocation = await peopleRoute("POST /api/principals/revoke-sign-in", {
      principals: roster, invites: new InviteStore(), newCode: () => "", publicUrl: undefined,
      callerId: () => ada.identities[0], refusedAdmin: () => { authorityChecks++; return roster.roleOf(ada.identities[0]!) !== "admin"; },
      readJson: async () => {
        new Principals().save(originalRoster.map(person => person.id === ada.id ? { ...person, role: "viewer" } : person));
        return revocation;
      },
      signOut: () => 0, usableSignIns: person => person.identities, retiredSignIn: () => false,
      planRemoval: () => async () => {}, boxesOf: () => ({ held: 0, quota: null }),
      lastActive: () => new Map(), doorType: () => undefined, log() {}, freshSignIn: () => ({ ok: true }), recordInvite: () => {}, record: () => {},
    });
    assert.equal(authorityChecks, 2);
    assert.equal(pendingRevocation?.status, 0);
    assert.equal(new Principals().byId(bob.id)?.identities.length, 2, "a request pending across the demotion cannot revoke a sign-in");
    roster.save(originalRoster);
    assert.equal((await post(revoke, revocation, bobHeaders)).status, 403);
    // INV-2338: the volume past 85% is on the Admin's People pane, with what takes the room; a member is refused the pane.
    const disk = ((await (await fetch(`${BASE}/api/people`, { headers: ui })).json()) as { disk?: { level: string; percent: number; largest: { name: string }[] } }).disk;
    assert.deepEqual([disk?.level, disk?.percent], ["warn", 86]);
    assert.ok(disk !== undefined && disk.largest.length > 0, "the home's own entries, by size");
    assert.equal((await fetch(`${BASE}/api/people`, { headers: bobHeaders })).status, 403);
    assert.equal((await post(revoke, { ...revocation, principalId: ada.id })).status, 404);
    assert.equal((await post(revoke, revocation)).status, 200);
    assert.equal((await post(revoke, { principalId: bob.id, identity: bob.identities[0] })).status, 409, "a stale row click cannot revoke the last sign-in");
    assert.equal((await fetch(`${BASE}/api/me`, { headers: { cookie: laptop } })).status, 401);
    assert.equal((await fetch(`${BASE}/api/me`, { headers: bobHeaders })).status, 200);
    const adaAgain = (await (await post("/api/channels/invite", { principalId: ada.id })).json()) as Code;
    await login(adaAgain.code, "Ada on the laptop");
    const adaLaptop = (await people()).people.find(row => row.id === ada.id)!.identities.find(identity => !ada.identities.includes(identity))!;
    assert.equal((await post(revoke, { principalId: ada.id, identity: adaLaptop }, { ...ui, authorization: "", cookie: adaCookie })).status, 200);
    assert.equal((await people()).people.find(row => row.id === ada.id)?.lastAdmin, true);
    const oldFeishu = "removed-feishu:ou_ada";
    assert.equal((await post("/api/channels/records", { id: "removed-feishu", type: "feishu" })).status, 200);
    const conflict = await post("/api/channels/records?lang=zh", { id: "removed-feishu", type: "dingtalk" });
    assert.equal(conflict.status, 400);
    assert.match(((await conflict.json()) as { error: string }).error, /另选标识/);
    roster.reload();
    roster.save(roster.list().map(person => person.id === ada.id ? { ...person, identities: [...person.identities, oldFeishu] } : person));
    assert.equal((await post("/api/channels/records/remove", { id: "removed-feishu" })).status, 200);
    assert.equal((await fetch(`${BASE}/auth/removed-feishu`)).status, 404);
    const classicRoster = await (await fetch(`${BASE}/api/channels`, { headers: ui })).json() as {
      principals: (Row & { usableSignIns: string[]; retiredSignIns: string[] })[];
    };
    const classicAda = classicRoster.principals.find(person => person.id === ada.id)!;
    assert.deepEqual(classicAda.identities, [ada.identities[0], oldFeishu]);
    assert.deepEqual(classicAda.usableSignIns, ada.identities);
    assert.deepEqual(classicAda.retiredSignIns, [oldFeishu]);
    const lastUsable = await post(revoke, { principalId: ada.id, identity: ada.identities[0] }, { ...ui, authorization: "", cookie: adaCookie });
    assert.equal(lastUsable.status, 409);
    assert.equal((await lastUsable.json()).code, "sign-in-last-admin");
    const retiredSession = { "content-type": "application/json", cookie: sessionCookie(oldFeishu, sessionKey("t0k")).split(";")[0]! };
    assert.equal((await fetch(`${BASE}/api/me`, { headers: retiredSession })).status, 200);
    const noFallback = await post(revoke, { principalId: ada.id, identity: ada.identities[0] }, retiredSession);
    assert.equal(noFallback.status, 409, "a live session on a retired channel is not a usable fallback");
    assert.equal((await noFallback.json()).code, "sign-in-last-admin");
    assert.equal((await post(revoke, { principalId: ada.id, identity: oldFeishu }, { ...ui, authorization: "", cookie: adaCookie })).status, 200);

    // Removing Bob takes him off the roster and signs him out of every browser at once.
    const pending = (await (await post("/api/channels/invite", { principalId: bob.id })).json()) as Code;
    const sideDoor = (await (await post("/api/mcp/tokens", { principalId: bob.id, label: "Bob's IDE" })).json()) as { token: string };
    const mcp = () => post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { "content-type": "application/json", authorization: `Bearer ${sideDoor.token}` });
    assert.equal((await mcp()).status, 200);
    const adaDoor = (await (await post("/api/mcp/tokens", { label: "Ada's IDE" }, { "content-type": "application/json", cookie: adaCookie })).json()) as { token: string };
    assert.equal((await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { "content-type": "application/json", authorization: `Bearer ${adaDoor.token}` })).status, 200, "a token issued to a sign-in works");
    assert.equal((await post("/api/principals/remove", { principalId: bob.id })).status, 200);
    rows = (await people()).people;
    assert.deepEqual(rows.map(row => row.name), ["Ada"]);
    assert.ok(!(await people()).invites.some(invite => invite.code === pending.code), "his own codes go with him");
    assert.equal((await fetch(`${BASE}/api/me`, { headers: bobHeaders })).status, 401);
    assert.equal((await mcp()).status, 401, "and out of the side door");

    t.mock.timers.enable({ apis: ["Date"], now: adaExpiry });
    const legacyIdentity = "web:0123456789ab";
    roster.reload();
    roster.save(roster.list().map(person => person.id === ada.id ? { ...person, identities: [...person.identities, legacyIdentity] } : person));
    const renewedAda = (await (await post("/api/channels/invite", { principalId: ada.id })).json()) as Code;
    const freshCookie = await login(renewedAda.code, "Ada after expiry");
    const afterExpiry = await (await fetch(`${BASE}/api/channels`, { headers: ui })).json() as typeof classicRoster;
    const renewed = afterExpiry.principals.find(person => person.id === ada.id)!;
    const [freshIdentity] = renewed.usableSignIns;
    assert.ok(freshIdentity && freshIdentity !== adaIdentity && freshIdentity !== legacyIdentity);
    assert.deepEqual(renewed.usableSignIns, [freshIdentity], "neither expired nor undated browser links are usable backups (INV-2090)");
    assert.deepEqual(renewed.retiredSignIns, [adaIdentity]);
    const freshHeaders = { ...ui, authorization: "", cookie: freshCookie };
    const revokeFresh = await post(revoke, { principalId: ada.id, identity: freshIdentity }, freshHeaders);
    assert.equal(revokeFresh.status, 409);
    assert.equal((await revokeFresh.json()).code, "sign-in-last-admin");
    assert.equal((await post(revoke, { principalId: ada.id, identity: adaIdentity }, freshHeaders)).status, 200);

    assert.equal((await post("/api/channels/records", { id: "web", type: "feishu" })).status, 200);
    saveConfig({ env: { WEB_APP_ID: "fixture-app", WEB_APP_SECRET: "fixture-secret" } });
    const feishuIdentity = "web:ou_ada";
    roster.reload();
    const saveAdaLinks = (...identities: string[]) => post("/api/principals", {
      principals: roster.list().map(person => person.id === ada.id ? { ...person, identities: [...person.identities, ...identities] } : person),
    });
    assert.equal((await saveAdaLinks("web", "web:")).status, 200);
    const incompleteBackup = await post(revoke, { principalId: ada.id, identity: freshIdentity }, freshHeaders);
    assert.equal(incompleteBackup.status, 409);
    assert.equal((await incompleteBackup.json()).code, "sign-in-last-admin");
    assert.equal((await saveAdaLinks("web", "web:", feishuIdentity)).status, 200);
    const begin = await fetch(`${BASE}/auth/web`, { redirect: "manual" });
    assert.equal(begin.status, 302);
    const state = new URL(begin.headers.get("location")!).searchParams.get("state")!;
    const callback = await fetch(`${BASE}/auth/web/callback?state=${state}&code=fixture`, { redirect: "manual", headers: { cookie: begin.headers.getSetCookie()[0]!.split(";")[0]! } }); // the browser that started it
    assert.equal(callback.status, 302, await callback.clone().text());
    const feishuHeaders = { "content-type": "application/json", cookie: callback.headers.getSetCookie()[0]!.split(";")[0]! };
    assert.equal((await fetch(`${BASE}/api/me`, { headers: feishuHeaders })).status, 200);
    const withFeishu = await (await fetch(`${BASE}/api/channels`, { headers: ui })).json() as typeof classicRoster;
    assert.deepEqual(withFeishu.principals.find(person => person.id === ada.id)?.usableSignIns, [freshIdentity, feishuIdentity]);
    assert.equal((await post(revoke, { principalId: ada.id, identity: freshIdentity }, feishuHeaders)).status, 200);

    // INV-2138: links from before INV-2090 carry no expiry. The browser Ada is in now has proven its link works, so she can cut off a lost laptop's.
    const lostLaptop = "web:fedcba987654";
    roster.reload();
    roster.save(roster.list().map(person => person.id === ada.id ? { ...person, identities: [lostLaptop, legacyIdentity] } : person));
    const legacySession = { "content-type": "application/json", cookie: sessionCookie(legacyIdentity, sessionKey("t0k")).split(";")[0]! };
    assert.equal((await fetch(`${BASE}/api/me`, { headers: legacySession })).status, 200);
    const ownUndated = await post(revoke, { principalId: ada.id, identity: legacyIdentity }, legacySession);
    assert.equal(ownUndated.status, 409, "the other undated link is not known to work");
    assert.equal((await ownUndated.json()).code, "sign-in-last-admin");
    assert.equal((await post(revoke, { principalId: ada.id, identity: lostLaptop }, legacySession)).status, 200, "the lost laptop's link can be revoked");

    roster.reload();
    roster.save(roster.list().map(person => person.id === ada.id ? { ...person, identities: [oldFeishu] } : person));
    assert.deepEqual((await people()).people.find(row => row.id === ada.id)?.identities, [oldFeishu]);
    assert.equal((await fetch(`${BASE}/api/me`, { headers: retiredSession })).status, 200);
    const protectedSignIn = await post(revoke, { principalId: ada.id, identity: oldFeishu }, retiredSession);
    assert.equal(protectedSignIn.status, 409);
    assert.equal((await protectedSignIn.json()).code, "sign-in-last");
    assert.equal((await fetch(`${BASE}/api/me`, { headers: retiredSession })).status, 200, "a refused revocation keeps the current session working");
    assert.equal((await post(revoke, { principalId: ada.id, identity: oldFeishu })).status, 200);
    const remainingAdmin = (await people()).people.find(row => row.id === ada.id)!;
    assert.deepEqual(remainingAdmin.identities, []);
    assert.equal(remainingAdmin.lastAdmin, true, "revoking the only recorded identity does not remove the admin");

    // INV-2313: every act above that changed who may do what has its line, written before it took effect, and the refused
    // ones (the last admin's removal, demotion and sign-out) have none. Who, at which role, from where; never a credential.
    const ledger = join(home, "administration.jsonl");
    const lines = () => readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, string>);
    const acts = lines().map(line => [line.act, line.person, line.subject ?? line.after ?? ""]);
    assert.ok(!acts.some(([act, person]) => person === ada.id && (act === "people.remove" || act === "people.role" || act === "people.sign-out")), "a refused act writes nothing");
    assert.deepEqual(acts.filter(([act]) => act === "people.remove"), [["people.remove", bob.id, ""]]);
    assert.ok(acts.some(([act, person, subject]) => act === "people.sign-in-revoke" && person === bob.id && subject === laptopIdentity), "the laptop's sign-in, by name");
    assert.ok(acts.some(([act, person, subject]) => act === "people.sign-in-link" && person === ada.id && subject === feishuIdentity), "a sign-in a roster save linked");
    for (const line of lines()) {
      assert.ok(line.at && line.act && line.by && line.role && line.address, `who, at which role, from where: ${JSON.stringify(line)}`);
    }
    assert.equal(lines().find(line => line.act === "people.sign-in-revoke" && line.subject === adaLaptop)?.by, ada.id, "a session's act names its person");
    assert.equal(lines().find(line => line.act === "people.remove")?.by, "operator", "the installation's own credential names nobody");
    const written = readFileSync(ledger, "utf8");
    for (const secret of ["t0k", sideDoor.token, adaDoor.token, forAda.code, forBob.code, bobAgain.code, pending.code, adaCookie, "fixture-secret"])
      assert.ok(!written.includes(secret), "no credential in any line");

    // A line that cannot be written refuses the act, and nothing changes (docs/111 §7).
    const cleo = (await (await post("/api/channels/invite", { role: "driver" })).json()) as Code;
    const cleoCookie = await login(cleo.code, "Cleo"), cleoId = (await people()).people.find(row => row.name === "Cleo")!.id;
    const withPhone = new Principals().list().map(person => person.id === cleoId ? { ...person, identities: [...person.identities, "web:cleo-phone"] } : person);
    assert.equal((await post("/api/principals", { principals: withPhone })).status, 200);
    // A sign-in given to two people would be dropped from the second without a word, so the ledger would say a link that never was.
    const linesBefore = lines().length;
    const twice = await post("/api/principals", { principals: withPhone.map(person => person.id === ada.id ? { ...person, identities: [...person.identities, " web:cleo-phone"] } : person) });
    assert.deepEqual([twice.status, ((await twice.json()) as { code: string }).code], [409, "principals-identity-twice"]);
    assert.equal(lines().length, linesBefore, "a refused save writes nothing");
    // INV-3418: somebody added on the page gets an id the same way, whatever id the page sends for them; and one id cannot be two rows.
    // Dee is sent with somebody's sign-in for an id, Eli with none (where the page used to take the first sign-in, or the name).
    const added = await post("/api/principals", { principals: [...withPhone, { id: "web:cleo-phone", name: "Dee", role: "viewer", identities: ["web:dee"] }, { name: "Eli", role: "viewer", identities: ["web:eli"] }] });
    const now = ((await added.json()) as { principals: { id: string; name: string }[] }).principals, dee = now.find(person => person.name === "Dee")!, eli = now.find(person => person.name === "Eli")!;
    assert.ok(added.status === 200 && /^p-[\w-]{12}$/.test(dee.id) && /^p-[\w-]{12}$/.test(eli.id) && dee.id !== eli.id, `Dee is kept under ${dee.id}, Eli under ${eli.id}`);
    assert.equal((await post("/api/principals/remove", { principalId: eli.id })).status, 200);
    const sameId = await post("/api/principals", { principals: [...new Principals().list(), { ...new Principals().list().find(person => person.id === dee.id)!, name: "Dee again", identities: ["web:dee-2"] }] });
    assert.deepEqual([sameId.status, ((await sameId.json()) as { code: string }).code], [409, "principals-id-twice"]);
    assert.equal((await post("/api/principals/remove", { principalId: dee.id })).status, 200);
    // The line cannot be written (a member filled the disk): taking Cleo's access away still works, giving her more does not
    // (docs/111 §7, INV-2337). What took effect waits in memory and the People pane says so until it is written.
    rmSync(ledger); mkdirSync(ledger); // appending to a directory fails, as a full or read-only disk does
    const cleoRow = () => new Principals().byId(cleoId)!;
    const refusedAct = async (path: string, body: unknown) => {
      const reply = await post(path, body);
      assert.deepEqual([reply.status, ((await reply.json()) as { code: string }).code], [503, "admin-ledger-failed"], path);
    };
    const roleSet = (role: string) => ({ principals: new Principals().list().map(person => person.id === cleoId ? { ...person, role } : person) });
    await refusedAct("/api/principals", roleSet("admin"));
    assert.equal(cleoRow().role, "driver", "not promoted");
    assert.equal((await post("/api/principals", roleSet("viewer"))).status, 200, "a lower role is taken away");
    assert.equal(cleoRow().role, "viewer");
    assert.equal((await post("/api/principals/revoke-sign-in", { principalId: cleoId, identity: "web:cleo-phone" })).status, 200);
    assert.equal((await post("/api/principals/logout", { principalId: cleoId })).status, 200);
    assert.equal((await fetch(`${BASE}/api/me`, { headers: { cookie: cleoCookie } })).status, 401, "signed out everywhere");
    assert.equal((await post("/api/principals/remove", { principalId: cleoId })).status, 200);
    assert.equal(new Principals().byId(cleoId), undefined, "and removed");
    const notice = async () => ((await (await fetch(`${BASE}/api/people`, { headers: ui })).json()) as { ledger: { failing?: { reason: string }; pending: number } }).ledger;
    assert.deepEqual([(await notice()).failing?.reason, (await notice()).pending], ["other", 4], "the page: why, and four lines waiting");
    rmSync(ledger, { recursive: true }); // the disk has room again
    assert.deepEqual(await notice(), { pending: 0, lost: 0 }, "every waiting line is written and the notice is gone");
    const late = lines().filter(line => line.person === cleoId && line.recordedLate !== undefined).map(line => line.act);
    assert.deepEqual(late, ["people.role", "people.sign-in-revoke", "people.sign-out", "people.remove"], "in order, each with when it happened and when it was written");
    assert.ok(lines().filter(line => line.recordedLate !== undefined).every(line => String(line.at) <= line.recordedLate!), "written after it happened");
    // An invite's record is tokens.jsonl's: when that cannot be written, no code is made.
    const tokens = join(home, "tokens.jsonl"), invitesBefore = (await people()).invites.length;
    rmSync(tokens, { force: true }); mkdirSync(tokens);
    await refusedAct("/api/channels/invite", { role: "viewer" });
    assert.equal((await people()).invites.length, invitesBefore, "no code was made");
    rmSync(tokens, { recursive: true });
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    if (previousPublicUrl === undefined) delete process.env.AGENTBOX_PUBLIC_URL;
    else process.env.AGENTBOX_PUBLIC_URL = previousPublicUrl;
    rmSync(home, { recursive: true, force: true });
  }
});

test("a lifetime is one of the offered ones, and only a roster that loses its every admin is refused", () => {
  assert.equal(inviteMinutes(60), 60);
  assert.equal(inviteMinutes(7 * 24 * 60), 7 * 24 * 60);
  assert.equal(inviteMinutes(5), 15);
  assert.equal(inviteMinutes("60"), 15);
  assert.equal(leavesNoAdmin([{ role: "admin" }, { role: "driver" }], [{ role: "driver" }]), true);
  assert.equal(leavesNoAdmin([{ role: "admin" }, { role: "admin" }], [{ role: "admin" }]), false);
  assert.equal(leavesNoAdmin([{ role: "driver" }], []), false, "a roster with no admin yet is the operator's to build");
});

test("a week-long code outlives a restart, works once after it, and is never written or logged (INV-2082)", async () => {
  const home = tempDir("agentbox-people-restart-");
  enableTestInvites(home);
  const previous = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = home;
  const logs: string[] = [];
  let stop: (() => void) | undefined, base = "";
  const start = () => startWebServer({ port: 0, host: "127.0.0.1", token: "t0k", useBox: false, onLog: line => logs.push(line), onReady: url => { base = url; } });
  try {
    stop = await start();
    const made = await fetch(`${base}/api/channels/invite`, { method: "POST", headers: ui, body: JSON.stringify({ role: "driver", minutes: 7 * 24 * 60 }) });
    const { code } = (await made.json()) as Code;
    stop(); stop = await start(); // Save & restart, a door change, an upgrade
    const listed = ((await (await fetch(`${base}/api/people`, { headers: ui })).json()) as { invites: Code[] }).invites;
    assert.equal(listed.length, 1, "still pending");
    assert.equal(listed[0]!.code, undefined, "and not shown again: only its hash was kept");
    const redeem = () => fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, name: "Cleo" }) });
    assert.equal((await redeem()).status, 200);
    assert.equal((await redeem()).status, 400, "once");
    assert.ok(!readFileSync(join(home, "invites.json"), "utf8").includes(code));
    assert.ok(logs.every(line => !line.includes(code)), "never logged");
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.AGENTBOX_HOME;
    else process.env.AGENTBOX_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
