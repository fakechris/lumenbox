/** Everyone's standing approvals and website logins, as an Admin of an organisation reads and takes them back (docs/111 §2.1). */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import type { BoxEntry } from "../box/boxes.ts";
import type { SiteSessionRecord } from "../protocol/browser-session.ts";
import { tr } from "../i18n/messages.ts";
import { NEXT_SET_EVERYONE_JS } from "./next-set-everyone-ui.ts";
import { PAGE_READ_JS } from "./page-read.ts";
import { type SecurityCenterContext, type SecurityCenterDeps, securityCenterRoute } from "./security-center-routes.ts";

const session = (boxId: string, domain: string) => ({ id: `${boxId}:1:${domain}`, boxId, display: 1, domain, origin: `https://${domain}`,
  source: "chrome", cookieCount: 1, storageKeys: 0, importedAt: "2027-01-02T00:00:00Z" }) as SiteSessionRecord;

function installation(options: { organisation?: boolean; admin?: boolean; offline?: string[]; unwritten?: boolean } = {}) {
  const grants = [
    { fingerprint: "f1", agentId: "a-olivia", personId: "olivia", description: "bash: secret one" },
    { fingerprint: "f2", agentId: "a-dee", principalId: "dee", description: "bash: secret two" },
    { fingerprint: "f3", agentId: "a-dee", description: "bash: nobody written, in Dee's own sandbox" },
    { fingerprint: "f4", agentId: "a-team", description: "bash: nobody written, in the Team sandbox" },
    { fingerprint: "f6", agentId: "a-left", personId: "leo", description: "bash: in a sandbox kept after Leo left" },
    { fingerprint: "f5", agentId: "a-gone", personId: "left", description: "bash: somebody who left" },
  ];
  const sessions = [session("box-olivia", "mail.example.com"), session("box-dee", "docs.example.com"), session("box-dee", "shop.example.com"), session("box-team", "crm.example.com"), session("box-gone", "old.example.com")];
  const acts: Record<string, unknown>[] = [];
  const boxes = [{ id: "box-olivia", name: "Olivia's", members: ["olivia"] }, { id: "box-dee", name: "Dee's", members: ["dee"] }, { id: "box-team", name: "Front desk", members: "everyone" },
    { id: "box-left", name: "Leo's", members: ["leo"] }] as unknown as BoxEntry[];
  const agentBox: Record<string, string> = { "a-left": "box-left", "a-olivia": "box-olivia", "a-dee": "box-dee", "a-team": "box-team" };
  const deps = {
    standingGrants: () => [...grants],
    revokeStanding: (fingerprint: string) => { const at = grants.findIndex(one => one.fingerprint === fingerprint); if (at < 0) return false; grants.splice(at, 1); return true; },
    browserSessions: () => [...sessions],
    revokeBrowserSession: async (one: SiteSessionRecord) => { if (options.offline?.includes(one.boxId)) return false; sessions.splice(sessions.findIndex(row => row.id === one.id), 1); return true; },
    roster: { people: () => [{ id: "olivia", name: "Olivia" }, { id: "dee", name: "Dee" }], boxes: () => boxes, boxOf: (id: string) => agentBox[id] },
  } as unknown as SecurityCenterDeps;
  const ask = async (route: string, body: Record<string, unknown> = {}) => {
    let answer: { status: number; body: Record<string, unknown> } | undefined;
    await securityCenterRoute(deps, {
      route, role: options.admin === false ? "driver" : "admin", principalId: "olivia", locale: "en", isOrganisation: options.organisation !== false,
      searchParams: new URLSearchParams(), body: async () => body, send: (status: number, sent: unknown) => { answer = { status, body: sent as Record<string, unknown> }; },
      refusedAdmin: () => { if (options.admin !== false) return false; answer = { status: 403, body: {} }; return true; },
      adminActRefused: (act: Record<string, unknown>) => { if (options.unwritten) { answer = { status: 503, body: {} }; return true; } acts.push(act); return false; }, log: () => {},
    } as unknown as SecurityCenterContext);
    return answer!;
  };
  return { ask, acts, grants, sessions };
}

test("an Admin sees whose approvals and website logins there are as counts: never what was approved, nor which site", async () => {
  const { ask } = installation();
  const got = await ask("GET /api/permissions/everyone");
  assert.deepEqual(got, { status: 200, body: { holders: [
    { key: "person:dee", name: "Dee", approvals: 2, logins: 2 },
    { key: "person:olivia", name: "Olivia", approvals: 1, logins: 1 },
    { key: "box:box-team", name: "Front desk", team: true, approvals: 1, logins: 1 },
    { key: "box:box-left", name: "Leo's", approvals: 1, logins: 0 },
    { key: "nobody", approvals: 1, logins: 0 },
  ] } }, "what nobody is written down for is the sandbox's: its one person's, or the Team sandbox's; a person who left is nobody; the login of a sandbox that is gone is no login");
  assert.doesNotMatch(JSON.stringify(got), /secret|example\.com/);
});

test("taking back reaches those the page named and nobody else, a ledger line for each", async () => {
  const { ask, acts, grants } = installation();
  const got = await ask("POST /api/permissions/everyone/reset", { holders: ["person:dee", "person:dee", "box:box-team", "person:stranger"] });
  assert.equal(got.status, 200);
  assert.equal(got.body.count, 3);
  assert.deepEqual(grants.map(one => one.fingerprint), ["f1", "f6", "f5"]);
  assert.deepEqual(acts, [{ act: "permissions.reset-others", person: "dee" }, { act: "permissions.reset-others", box: "box-team", boxName: "Front desk" }]);
  for (const body of [{}, { holders: [] }, { holders: "person:dee" }, { holders: [1] }])
    assert.equal((await ask("POST /api/permissions/everyone/reset", body)).status, 400, "a press that names nobody takes nothing back");
  assert.equal(grants.length, 3);
});

test("a sandbox that does not answer keeps its logins and is named; the others are signed out", async () => {
  const { ask, acts, sessions } = installation({ offline: ["box-dee"] });
  const got = await ask("POST /api/permissions/everyone/clear-browser", { holders: ["person:dee", "person:olivia"] });
  assert.equal(got.body.count, 1);
  assert.deepEqual(got.body.offline, ["Dee's"]);
  assert.deepEqual(sessions.map(one => one.boxId), ["box-dee", "box-dee", "box-team", "box-gone"]);
  assert.deepEqual(acts.map(act => [act.act, act.person]), [["permissions.clear-others", "dee"], ["permissions.clear-others", "olivia"]]);
});

test("a member is refused, a personal installation has no such thing, and an act refused by the ledger does nothing", async () => {
  for (const route of ["GET /api/permissions/everyone", "POST /api/permissions/everyone/reset", "POST /api/permissions/everyone/clear-browser"]) {
    const body = { holders: ["person:dee"] };
    assert.equal((await installation({ admin: false }).ask(route, body)).status, 403);
    assert.equal((await installation({ organisation: false }).ask(route, body)).status, 404);
    if (route.startsWith("GET")) continue;
    const unwritten = installation({ unwritten: true });
    assert.equal((await unwritten.ask(route, body)).status, 503);
    assert.equal(unwritten.grants.length + unwritten.sessions.length, 11);
  }
});

class Node {
  kids: Node[] = []; dataset: Record<string, string> = {}; disabled = false; press?: () => void;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(kid: Node) { this.kids.push(kid); return kid; }
  setAttribute() {}
  addEventListener(_: string, run: () => void) { this.press = run; }
  all(): Node[] { return [this, ...this.kids.flatMap(kid => kid.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
}

test("the page asks first and says who a press reaches, and sends exactly those", async () => {
  const sent: [string, unknown][] = [], said: string[] = [];
  const first = [{ key: "person:dee", name: "Dee", approvals: 2, logins: 0 }, { key: "box:b", name: "Front desk", team: true, approvals: 1, logins: 3 }];
  const context = vm.createContext({
    el: (tag: string, cls?: string, words?: string) => new Node(tag, cls, words ?? ""), t: (key: string, args?: Record<string, string>) => tr(key, "en", args),
    next: { view: "settings" }, render: () => {}, toast: (words: string) => said.push(words), failed: (error: Error) => said.push(error.message),
    getJson: async () => ({ holders: first }), postJson: async (path: string, body: unknown) => { sent.push([path, body]); return { count: 3, holders: [] }; },
  });
  new vm.Script(PAGE_READ_JS + NEXT_SET_EVERYONE_JS).runInContext(context);
  const draw = () => { const view = new Node("div"); (context.renderEveryonesApprovals as (view: Node) => void)(view); return view; };
  const settle = () => new Promise(done => setTimeout(done, 5));
  draw(); await settle();
  const ask = draw().all().find(node => node.dataset.everyone === "approvals:all")!;
  ask.press!();
  const asked = draw(), sure = asked.all().find(node => node.dataset.everyoneSure === "approvals:all")!;
  assert.match(asked.text(), /Dee/); assert.match(asked.text(), /Front desk \(Team sandbox\)/);
  assert.deepEqual(sent, [], "nothing is done by the first press");
  sure.press!(); await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [["/api/permissions/everyone/reset", { holders: ["person:dee", "box:b"] }]]);
  assert.equal(said.length, 1);
  assert.match(draw().text(), new RegExp(tr("ui.next.everyone.none", "en").slice(0, 12)));
});
