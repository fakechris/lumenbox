/**
 * Revoking one sign-in on the rebuilt Settings → Team pane (INV-2352): which sign-ins are offered Revoke…, that it is
 * asked in the page before anything is sent, what is sent, and that a refusal is shown as the server words it. Who may
 * revoke, and which revocations the server refuses, is people-routes.test.ts's (a member gets 403 on the real server).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_SET_TEAM_JS } from "./next-set-team-ui.ts";
import { tr } from "../i18n/messages.ts";
import { PAGE_READ_JS } from "./page-read.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  disabled = false;
  value = "";
  style = {};
  dataset = {};
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  buttons(words: string): Node[] { return this.all().filter(node => node.tag === "button" && node.textContent === words); }
  press(words: string) { const found = this.buttons(words); assert.equal(found.length, 1, `one button "${words}"`); found[0]!.handlers.get("click")!(); }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
const ADA = { id: "ada", name: "Ada", role: "admin", identities: ["web:aaaaaaaaaaaa", "removed-feishu:ou_ada"], lastAdmin: true, doors: [], boxes: { held: 0, quota: null } };
const BOB = { id: "bob", name: "Bob", role: "driver", identities: ["feishu:ou_bob", "web:bbbbbbbbbbbb"], lastAdmin: false, doors: [], boxes: { held: 0, quota: null } };
const CY = { id: "cy", name: "Cy", role: "viewer", identities: ["feishu:ou_cy"], lastAdmin: false, doors: [], boxes: { held: 0, quota: null } };
const CHANNELS = {
  principals: [
    { id: "ada", usableSignIns: ["web:aaaaaaaaaaaa"], retiredSignIns: ["removed-feishu:ou_ada"] },
    { id: "bob", usableSignIns: ["feishu:ou_bob", "web:bbbbbbbbbbbb"], retiredSignIns: [] },
    { id: "cy", usableSignIns: ["feishu:ou_cy"], retiredSignIns: [] },
  ],
};

function page() {
  const reads: string[] = [], posts: Array<{ path: string; body: Record<string, unknown> }> = [], toasts: string[] = [], failures: string[] = [];
  let refuse: string | null = null, view = new Node("main");
  const none = () => null;
  const context = vm.createContext({
    isOrganisation: () => true,
    next: { view: "settings" }, settings: { pane: "team" },
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t,
    selectOf: () => new Node("select"), labelled: (_words: string, node: Node) => node, fact: (a: string, b: string) => new Node("div", "fact", `${a} ${b}`),
    agoText: String, orgSkillsBlock: none, limitsBlock: none, helpHookBlock: none, memoryReviewBlock: none, serviceTokensBlock: none, loadLimits() {}, refresh() {},
    removeMemberComputerDialog() {}, toast: (words: string) => toasts.push(words), failed: (error: Error) => failures.push(error.message),
    setTimeout: () => 0, clearTimeout: () => {},
    getJson: (path: string) => {
      reads.push(path);
      if (path === "/api/people") return Promise.resolve({ people: structuredClone([ADA, BOB, CY]), installation: { mode: "organisation" }, invites: [] });
      if (path === "/api/channels") return Promise.resolve(structuredClone(CHANNELS));
      return Promise.reject(new Error("not this test's"));
    },
    postJson: (path: string, body: Record<string, unknown>) => {
      posts.push({ path, body: JSON.parse(JSON.stringify(body)) });
      return refuse === null ? Promise.resolve({ principals: [] }) : Promise.reject(new Error(refuse));
    },
    render: () => { view = new Node("main"); vm.runInContext("renderTeamPane(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_TEAM_JS, context);
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  const person = (name: string) => view.all().find(node => node.cls === "person-row" && node.children[0]!.text().includes(name))!;
  const open = async (name: string) => { person(name).press(t("ui.next.team.signIns.count", { n: 2 })); await settle(); return person(name); };
  return { reads, posts, toasts, failures, settle, person, open, refusing(words: string) { refuse = words; }, draw: () => vm.runInContext("render()", context) };
}

test("an Admin opens a person's sign-ins, presses Revoke… on one, is asked, and only Revoke this sign-in sends it", async () => {
  const at = page();
  at.draw(); await at.settle();
  assert.ok(!at.reads.includes("/api/channels"), "nothing about sign-ins is read until a person's are opened");
  let bob = await at.open("Bob");
  assert.match(bob.text(), /feishu:ou_bob/);
  assert.match(bob.text(), /the browser\s+web:bbbbbbbbbbbb/);
  assert.equal(bob.buttons(t("ui.next.team.signIns.revoke")).length, 2, "either of two sign-ins may be revoked");

  bob.buttons(t("ui.next.team.signIns.revoke"))[1]!.handlers.get("click")!();
  bob = at.person("Bob");
  assert.match(bob.text(), /Remove web:bbbbbbbbbbbb from Bob\? They remain a staff member\./);
  assert.equal(at.posts.length, 0, "Revoke… asks before it sends");
  bob.press(t("ui.next.team.keep"));
  assert.doesNotMatch(at.person("Bob").text(), /They remain a staff member/);

  at.person("Bob").buttons(t("ui.next.team.signIns.revoke"))[1]!.handlers.get("click")!();
  at.person("Bob").press(t("ui.next.team.signIns.revokeSure")); await at.settle();
  assert.deepEqual(at.posts, [{ path: "/api/principals/revoke-sign-in", body: { principalId: "bob", identity: "web:bbbbbbbbbbbb" } }]);
  assert.deepEqual(at.toasts, ["Bob can no longer sign in with web:bbbbbbbbbbbb"]);
  assert.equal(at.reads.filter(path => path === "/api/people").length, 2, "the roster is read afresh after a revocation");
  assert.equal(at.reads.filter(path => path === "/api/channels").length, 2, "and so is which sign-ins still work");
});

test("the only Admin may revoke a sign-in that no longer works but not their last usable one; a single sign-in goes with the person", async () => {
  const at = page();
  at.draw(); await at.settle();
  const ada = await at.open("Ada");
  assert.match(ada.text(), /removed-feishu:ou_ada\s+· no longer works for signing in/);
  const offered = ada.all().filter(node => node.cls === "fact" && node.buttons(t("ui.next.team.signIns.revoke")).length).map(node => node.children[0]!.text());
  assert.equal(offered.length, 1);
  assert.match(offered[0]!, /removed-feishu:ou_ada/, "only the retired one");

  at.person("Cy").press(t("ui.next.team.signIns.count", { n: 1 })); await at.settle();
  const cy = at.person("Cy");
  assert.equal(cy.buttons(t("ui.next.team.signIns.revoke")).length, 0);
  assert.match(cy.text(), /Their only sign-in: to take it away, remove the person\./);
});

test("a revocation the server refuses is shown in its words and nothing is left half-asked", async () => {
  const at = page();
  at.draw(); await at.settle();
  await at.open("Bob");
  at.refusing("The last admin must keep at least one usable sign-in.");
  at.person("Bob").buttons(t("ui.next.team.signIns.revoke"))[0]!.handlers.get("click")!();
  at.person("Bob").press(t("ui.next.team.signIns.revokeSure")); await at.settle();
  assert.deepEqual(at.failures, ["The last admin must keep at least one usable sign-in."]);
  assert.equal(at.toasts.length, 0);
  assert.doesNotMatch(at.person("Bob").text(), /They remain a staff member/);
});
