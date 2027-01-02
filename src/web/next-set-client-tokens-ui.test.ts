/**
 * The client API's tokens on the rebuilt page (INV-2316): what the forms send to the routes that already decide
 * (client-token-routes.ts; the round trip mint → list → revoke → `/api/v1/me` 401 is client-api/contract.test.ts),
 * that a token's value is shown once and never in the list, and that only an Admin is offered service tokens.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { PAGE_READ_JS } from "./page-read.ts";
import { NEXT_SET_CLIENT_TOKENS_JS } from "./next-set-client-tokens-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  value = "";
  type = "";
  checked = false;
  placeholder = "";
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  parent?: Node;
  appendChild(child: Node) { this.children.push(child); child.parent = this; }
  replaceWith(other: Node) { const rows = this.parent!.children; rows[rows.indexOf(this)] = other; other.parent = this.parent; }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  button(words: string): Node { const found = this.all().find(node => node.tag === "button" && node.textContent === words); assert.ok(found, `a button "${words}"`); return found; }
  tick(words: string): Node { const label = this.all().find(node => node.tag === "label" && node.text().includes(words)); assert.ok(label, `a tick "${words}"`); return label.children[0]!; }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
const FIXTURE = "lbxp_" + "0".repeat(48); // a fixture's value, never a real one
const SERVICE = "lbxs_" + "1".repeat(48);
const LISTED = {
  tokens: [
    { id: "c1", kind: "personal", principalId: "ann", label: "report script", scopes: ["work:read"], createdAt: "2026-11-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z", mine: true },
    { id: "c2", kind: "personal", principalId: "dee", label: "dee's", scopes: ["agents:read"], createdAt: "2026-11-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z", mine: false },
    { id: "c3", kind: "service", principalId: "ann", label: "Portal", scopes: ["work:read"], createdAt: "2026-11-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z", mine: true,
      view: { allAgents: false, agentIds: ["a1"], allWork: true, workIds: [], conversationText: false } },
  ],
  scopes: ["agents:read", "work:read", "chat:write"], serviceScopes: ["agents:read", "work:read"], maxDays: 365,
};

function page(role: "admin" | "driver") {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [], toasts: string[] = [];
  let answer: (path: string) => Promise<unknown> = () => Promise.resolve({});
  const numberField = (words: string, value: number) => { const label = new Node("label", "", words), input = new Node("input"); input.value = String(value); label.appendChild(input); return { label, input }; };
  const context = vm.createContext({
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, numberField,
    document: { createTextNode: (text: string) => new Node("#text", "", text) },
    next: { view: "settings", agents: { a1: { id: "a1", name: "Ada" }, a2: { id: "a2", name: "Bob" } } },
    taskRows: () => [{ id: "t1", title: "Quarterly report" }, { id: "t2", title: "sub", origin: { parentId: "t1" } }], // the work the page's store holds
    team: { people: [{ id: "ann", name: "Ann" }, { id: "dee", name: "Dee" }] },
    canOperateInstallation: () => role === "admin", render() {}, toast: (words: string) => toasts.push(words), failed: (error: Error) => { throw error; },
    signInAgainNotice: (words: string) => new Node("div", "needbox", words),
    getJson: (path: string) => { assert.equal(path, "/api/client-tokens"); return Promise.resolve(structuredClone(LISTED)); },
    postJson: (path: string, body: Record<string, unknown>) => { posts.push({ path, body: JSON.parse(JSON.stringify(body)) }); return answer(path); }, // the body as it goes over the wire
  });
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_SET_CLIENT_TOKENS_JS, context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const draw = (name: string) => vm.runInContext(`${name}()`, context) as Node | null;
  return { posts, toasts, settle, draw, answering(run: typeof answer) { answer = run; } };
}

test("a person issues a personal token for themselves: what they ticked is sent, its value is shown once, never in the list, and revoking sends its id", async () => {
  const at = page("driver");
  at.draw("personalTokensBlock"); await at.settle();
  let block = at.draw("personalTokensBlock")!;
  assert.match(block.text(), /report script/);
  assert.doesNotMatch(block.text(), /dee's|Portal/, "Mine lists the person's own personal tokens only");

  block.all().find(node => node.tag === "input" && node.placeholder.startsWith("Where"))!.value = "nightly";
  block.all().find(node => node.tag === "input" && node.placeholder.startsWith("Where"))!.handlers.get("input")!();
  const write = block.tick("Send messages"); write.checked = true; write.handlers.get("change")!();
  at.answering(() => Promise.resolve({ token: FIXTURE, credential: { id: "c9" } }));
  block.button(t("ui.next.mine.issue")).handlers.get("click")!(); await at.settle();
  assert.deepEqual(at.posts[0], { path: "/api/client-tokens", body: { kind: "personal", label: "nightly", scopes: ["agents:read", "work:read", "chat:write"], expiresInDays: 90 } });

  block = at.draw("personalTokensBlock")!;
  assert.equal(block.all().filter(node => node.textContent === FIXTURE).length, 1, "the value, once, in the just-issued notice");
  assert.equal(block.all().filter(node => node.cls === "tok-line" && node.text().includes(FIXTURE)).length, 0, "no list line carries it");
  assert.equal(at.draw("serviceTokensBlock"), null, "a member is not offered service tokens");
  block.button(t("ui.next.apitok.copied")).handlers.get("click")!();
  assert.doesNotMatch(at.draw("personalTokensBlock")!.text(), new RegExp(FIXTURE), "once copied, it is gone from the page");

  at.answering(() => Promise.resolve({ revoked: true }));
  block = at.draw("personalTokensBlock")!;
  block.all().find(node => node.cls === "tok-line")!.button(t("ui.next.apitok.revoke")).handlers.get("click")!(); await at.settle();
  assert.deepEqual(at.posts[1], { path: "/api/client-tokens/revoke", body: { id: "c1" } });

  // A sign-in too old to mint is told to sign in again; nothing is shown as issued.
  at.answering(() => Promise.reject(Object.assign(new Error("Sign in again to do this."), { data: { code: "sign-in-again" } })));
  at.draw("personalTokensBlock")!.button(t("ui.next.mine.issue")).handlers.get("click")!(); await at.settle();
  assert.ok(at.draw("personalTokensBlock")!.all().some(node => node.cls === "needbox" && node.textContent === "Sign in again to do this."));
});

test("an Admin issues a service token for a named integration with read scopes and a view that names what it reads, and sees everybody's tokens to revoke", async () => {
  const at = page("admin");
  at.draw("serviceTokensBlock"); await at.settle();
  let block = at.draw("serviceTokensBlock")!;
  assert.match(block.text(), /Portal · service token · Ann/);
  assert.match(block.text(), /dee's · personal token · Dee/, "another member's personal token, to revoke");
  assert.doesNotMatch(block.text(), /report script/, "the Admin's own personal tokens stay in Mine");
  assert.match(block.text(), /1 agent\(s\) · All work · no conversation text/);
  assert.ok(!block.all().some(node => node.tag === "label" && node.text().includes("Send messages")), "a service token is offered read scopes only");
  assert.ok(!block.all().some(node => node.tag === "label" && node.text().includes("sub")), "only top-level work is offered for the view");

  block.button(t("ui.next.apitok.issueService")).handlers.get("click")!();
  assert.deepEqual([at.posts.length, at.toasts.at(-1)], [0, t("ui.next.apitok.needName")], "an integration is named before it is minted");

  const name = block.all().find(node => node.tag === "input" && node.placeholder.startsWith("Which system"))!;
  name.value = "Customer portal"; name.handlers.get("input")!();
  const ada = block.tick("Ada"); ada.checked = true; ada.handlers.get("change")!();
  const work = block.tick("Quarterly report"); work.checked = true; work.handlers.get("change")!();
  assert.equal(block.tick("Include conversation text").checked, false, "conversation text is left out unless ticked");
  at.answering(() => Promise.resolve({ token: SERVICE, credential: { id: "c10" } }));
  block.button(t("ui.next.apitok.issueService")).handlers.get("click")!(); await at.settle();
  assert.deepEqual(at.posts[0], { path: "/api/client-tokens", body: {
    kind: "service", label: "Customer portal", scopes: ["agents:read", "work:read"], expiresInDays: 90,
    view: { allAgents: false, agentIds: ["a1"], allWork: false, workIds: ["t1"], conversationText: false },
  } });
  block = at.draw("serviceTokensBlock")!;
  assert.equal(block.all().filter(node => node.textContent === SERVICE).length, 1);
  assert.doesNotMatch(at.draw("personalTokensBlock")!.text(), new RegExp(SERVICE), "a service token's value is shown where it was issued, not in Mine");

  at.answering(() => Promise.resolve({ revoked: true }));
  const dee = block.all().find(node => node.cls === "tok-line" && node.text().includes("dee's"))!;
  dee.button(t("ui.next.apitok.revoke")).handlers.get("click")!(); await at.settle();
  assert.equal(at.posts.length, 1, "somebody else's token is asked for twice");
  dee.button(t("ui.next.apitok.revokeSure", { name: "Dee" })).handlers.get("click")!(); await at.settle();
  assert.deepEqual(at.posts[1], { path: "/api/client-tokens/revoke", body: { id: "c2" } });
});
