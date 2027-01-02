/** One home for each organisation setting: the console's pages and panels, the addresses they had before, and the way there from Settings. */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { tr } from "../i18n/messages.ts";
import { pageFunctions } from "./testing/first-screen-page.ts";
import type { TeachDraft } from "../host/teach-drafts.ts";
import { ADMIN_WORKSPACE_JS, CONSOLE_PAGES, SETTING_EDITOR_JS, WORKSPACES } from "./org-workspace-ui.ts";
import { installationRoute } from "./installation-routes.ts";
import { adminIdentity, orgAdminPage } from "./org-admin.ts";
import { teachingDraftsView } from "./teaching-drafts-view.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

const named = { ...CONSOLE_PAGES, ...Object.fromEntries(Object.entries(WORKSPACES).map(([key, [, label]]) => [key, label])) } as Record<string, string>;

test("every console page and panel has one name in each language, and no two share it", () => {
  for (const locale of ["zh", "en"] as const) {
    const seen = new Map<string, string>();
    for (const [key, label] of Object.entries(named)) {
      const words = tr(label, locale);
      assert.notEqual(words, label, `${key} has a name`);
      assert.equal(seen.get(words), undefined, `${key} and ${seen.get(words)} are both "${words}" in ${locale}`);
      seen.set(words, key);
    }
  }
});

test("the pages folded into another still open from an address saved before", () => {
  const found = ADMIN_WORKSPACE_JS.match(/movedPages=(\{.*?\});/);
  const moved = JSON.parse(found![1]!) as Record<string, string>;
  assert.deepEqual(moved, { enrol: "identity", diagnostics: "system" });
  for (const [old, now] of Object.entries(moved)) { assert.ok(!(old in named), `${old} is no page of its own`); assert.ok(now in named); }
});

function settingsOf(role: "admin" | "driver", organisation: boolean) {
  const made: { href: string; text: string }[] = [];
  const context = vm.createContext({
    isOrganisation: () => organisation, canOperateInstallation: () => role === "admin", location: { hash: "", search: "?lang=en" }, URLSearchParams,
    t: (key: string, args?: Record<string, string>) => tr(key, "en", args), el: (_: string, __: string, text: string) => ({ href: "", text }),
  });
  new vm.Script(SETTING_EDITOR_JS).runInContext(context);
  return { go: context.adminDestination as (key: string, tab?: string) => string, pages: context.adminPagesFor as (words: string) => string[],
    shortcut: (key: string) => { (context.adminShortcut as (view: unknown, key: string) => void)({ appendChild: (a: { href: string; text: string }) => made.push(a) }, key); return made.at(-1)!; } };
}

test("an organisation's settings open in the console for its Admin, and only there; anybody else's Settings are their own", () => {
  const admin = settingsOf("admin", true);
  for (const [key, page] of Object.entries({ system: "system", topology: "topology", team: "access", audit: "audit", guests: "guests", model: "advanced" }))
    assert.equal(admin.go(key), `/admin?lang=en#${page}`);
  for (const key of ["mine", "memory", "doors", "boxes", "skills", "vault", "supervision", "appearance"]) assert.equal(admin.go(key), "", `${key} holds the Admin's own`);
  for (const other of [settingsOf("driver", true), settingsOf("admin", false)])
    for (const key of ["system", "topology", "team", "doors", "mine"]) assert.equal(other.go(key), "", key);
});

test("a link to the console names the page it opens, and Settings' filter finds the console's pages by name", () => {
  const admin = settingsOf("admin", true);
  const link = admin.shortcut("credentials");
  assert.equal(link.href, "/admin#credentials");
  assert.match(link.text, /Secrets and tokens/);
  assert.deepEqual([...admin.pages("tokens")], ["credentials"]);
  assert.deepEqual([...admin.pages("skill drafts")], ["drafts"]);
  assert.deepEqual([...admin.pages("zzz")], []);
});

test("the console's page names every place once, in either language", () => {
  process.env.AGENTBOX_HOME = tempDir("console-page-");
  for (const locale of ["zh", "en"] as const) {
    const html = orgAdminPage(locale);
    assert.doesNotMatch(html, /\{\{/, "no words left out");
    for (const key of ["organisation", "credentials", "drafts", "system"]) assert.ok(html.includes(tr(named[key]!, locale)), key);
  }
});

test("renaming the organisation shows another Admin's change made meanwhile, and does not write over it", async () => {
  let name = "Acme", body: Record<string, unknown> = {};
  const acts: unknown[] = [];
  const post = () => installationRoute("POST /api/installation/name", {
    principals: {}, identity: { id: () => "i", name: () => name, named: () => true, rename: (to: string | null) => { name = to ?? "host"; } },
    record: (act: unknown) => { acts.push(act); return { ok: true }; }, refusedAdmin: () => false, readJson: async () => body,
  } as unknown as Parameters<typeof installationRoute>[1]);
  body = { name: "Mine", previous: "Older" };
  const late = await post();
  assert.equal(late!.status, 409);
  assert.equal((late!.body as { code: string; reread: boolean }).code, "installation-renamed");
  assert.equal((late!.body as { reread: boolean }).reread, true);
  assert.equal(name, "Acme"); assert.equal(acts.length, 0);
  body = { name: "Mine", previous: "Acme" };
  assert.equal((await post())!.status, 200); assert.equal(name, "Mine");
  body = { name: "As the phone apps and the personal edition send it" };
  assert.equal((await post())!.status, 200);
});

test("skill drafts: an Admin reads those in the sandboxes they may enter, and the number waiting counts only those", () => {
  const draft = (id: string, boxId: string, status: string) => ({ id, boxId, status, skill: null }) as unknown as TeachDraft;
  const view = teachingDraftsView([draft("a", "mine", "draft"), draft("b", "mine", "published"), draft("c", "private", "draft")], boxId => boxId === "mine");
  assert.deepEqual(view.drafts.map(one => one.id), ["a", "b"]);
  assert.equal(view.pending, 1);
});

test("from the console's event intake a waiting event opens its run: the address carries it, and only once", () => {
  const went: unknown[] = [], forkUi = { wanted: "", wantedAt: "" };
  const inConsole = pageFunctions(["openEventWork"], { orgEditor: "system", leaveForApp: (to: unknown) => went.push(to), forkUi });
  inConsole.openEventWork!({ agentId: "ada", conversation: "topic-1" }, "run-1");
  inConsole.openEventWork!({ agentId: "ada" }, "run-2");
  assert.deepEqual(JSON.parse(JSON.stringify(went)), [{ agent: "ada", fork: "run-1", conversation: "topic-1" }, { agent: "ada", fork: "run-2" }]);
  const addresses: string[] = [], here = "https://box.example/?agent=ada&fork=run-1&conversation=topic-1";
  const app = pageFunctions(["readViewAddress"], { forkUi, location: new URL(here), URLSearchParams, URL, selectView() {}, next: { view: "chat" }, settings: { pane: "" },
    history: { state: null, replaceState: (_: unknown, __: string, to: URL) => addresses.push(String(to)) }, document: { body: { dataset: {} } } });
  app.readViewAddress!();
  assert.equal(forkUi.wanted, "run-1");
  assert.deepEqual(addresses, ["https://box.example/?agent=ada&conversation=topic-1"]);
});

test("a sign-in app reads as connected only by its own channel's live connection", () => {
  const rows = (connection: string, credentials = true) => adminIdentity({ publicUrl: "https://box.example", publicUrlLocked: false },
    [{ id: "ding", type: "dingtalk", name: "feishu" }, { id: "feishu", type: "feishu" }], () => credentials, [{ name: "feishu", connection }]).records.map(r => r.connected);
  assert.deepEqual(rows("connected"), [false, true], "another channel's name is no connection of one's own");
  assert.deepEqual(rows("reconnecting"), [false, false]);
  assert.deepEqual(rows("connected", false), [false, false]);
});
