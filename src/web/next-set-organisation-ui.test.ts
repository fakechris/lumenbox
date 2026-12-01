import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import { NEXT_SET_ORGANISATION_JS } from "./next-set-organisation-ui.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  attributes = new Map<string, string>();
  classList = { add() {} };
  id = "";
  scrolled = false;
  focused = false;
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  button(words: string): Node {
    const found = this.all().find(node => node.tag === "button" && node.text().includes(words));
    assert.ok(found, `a button "${words}"`);
    return found;
  }
  querySelector(selector: string): Node | null { return this.all().find(node => "#" + node.id === selector) || null; }
  scrollIntoView() { this.scrolled = true; }
  focus() { this.focused = true; }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);

function page(role: "admin" | "driver" | "viewer", tokenResponse: unknown, auditResponse: unknown, organisation = true) {
  const reads: string[] = [], opened: string[] = [];
  const answer = (path: string): Promise<unknown> => {
    reads.push(path);
    const response = path === "/api/client-tokens" ? tokenResponse : path === "/api/audit?limit=5" ? auditResponse : new Error("unexpected request");
    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
  };
  const context = vm.createContext({
    el: (tag: string, cls?: string, words?: string) => new Node(tag, cls, words ?? ""),
    t,
    getJson: answer,
    canOperateInstallation: () => role === "admin",
    isOrganisation: () => organisation,
    openSettingsPane: (pane: string) => opened.push(pane),
    settings: { pane: "organisation" },
    next: { view: "settings" },
    doors: { data: { records: [], channels: [], publicUrl: "" }, error: "" },
    directory: { data: {} },
    directoryBlock: () => null,
    publicUrlBlock: () => new Node("div"),
    render() {},
  });
  vm.runInContext(NEXT_SET_ORGANISATION_JS, context);
  const draw = () => {
    const view = new Node("main");
    context.view = view;
    vm.runInContext("renderOrganisationPane(view)", context);
    return view;
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { reads, opened, draw, settle, context };
}

test("the organisation hub is admin-only and its links open the existing panes and team sections", async () => {
  const admin = page("admin", { tokens: [] }, { rows: [] });
  let view = admin.draw();
  await admin.settle();
  view = admin.draw();

  for (const title of ["ui.org.admin.people", "ui.org.admin.skills", "ui.org.admin.tokens", "ui.org.admin.boxes", "ui.org.admin.audit"]) {
    assert.ok(view.text().includes(tr(title, "en")));
  }
  view.button(tr("ui.org.admin.people", "en")).handlers.get("click")!();
  assert.deepEqual(admin.opened, ["team"]);
  assert.equal(vm.runInContext("organisationPendingTarget", admin.context), "org-admin-people");
  const target = new Node("section"); target.id = "org-admin-people"; view.appendChild(target);
  vm.runInContext("focusOrganisationTarget(view)", admin.context);
  assert.equal(target.scrolled, true);
  assert.equal(target.focused, true);

  for (const role of ["driver", "viewer"] as const) {
    const member = page(role, { tokens: [] }, { rows: [] });
    assert.equal(member.draw().text(), "");
    await member.settle();
    assert.deepEqual(member.reads, []);
  }
  const personal = page("admin", { tokens: [] }, { rows: [] }, false);
  assert.equal(personal.draw().text(), "");
  await personal.settle();
  assert.deepEqual(personal.reads, []);
});

test("the security overview reads only token metadata and five audit rows, never displaying secret fields", async () => {
  const auditRows = Array.from({ length: 6 }, (_, index) => ({
    who: "Synthetic actor " + (index + 1), act: "settings.changed", at: "2026-12-01T12:00:00Z", secret: "synthetic-audit-secret",
  }));
  const admin = page("admin", {
    tokens: [{
      kind: "service", label: "Synthetic monitor", scopes: ["agents:read"],
      expiresAt: "2099-01-01T00:00:00Z", lastUsedAt: null,
      token: "synthetic-token-secret", secretHash: "synthetic-token-hash",
    }],
  }, { rows: auditRows });
  admin.draw();
  await admin.settle();
  const rendered = admin.draw().text();

  assert.deepEqual(admin.reads, ["/api/client-tokens", "/api/audit?limit=5"]);
  assert.match(rendered, /Synthetic monitor/);
  assert.match(rendered, /Synthetic actor 5/);
  assert.doesNotMatch(rendered, /Synthetic actor 6/);
  assert.doesNotMatch(rendered, /synthetic-(?:audit-secret|token-secret|token-hash)/);
  assert.match(rendered, /Never used/i);
});

test("empty, failed, and signed-out overview reads have localized states and a retry", async () => {
  const empty = page("admin", { tokens: [] }, { rows: [] });
  empty.draw();
  await empty.settle();
  const emptyText = empty.draw().text();
  assert.match(emptyText, /No organisation tokens/);
  assert.match(emptyText, /No audit entries/);

  const failed = page("admin", new Error("offline"), new Error("offline"));
  failed.draw();
  await failed.settle();
  const failedView = failed.draw();
  assert.match(failedView.text(), /could not be loaded/i);
  assert.ok(failedView.button(tr("ui.org.security.retry", "en")));

  const signedOut = page("admin", new Error("401"), new Error("unauthorized"));
  signedOut.draw();
  await signedOut.settle();
  assert.match(signedOut.draw().text(), /sign-in has expired/i);
});

test("the new organisation labels have Chinese and English wording", () => {
  assert.equal(tr("ui.org.admin.title", "zh"), "组织管理");
  assert.equal(tr("ui.org.security.title", "en"), "Security overview");
});
