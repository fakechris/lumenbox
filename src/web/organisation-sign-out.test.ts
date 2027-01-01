/**
 * Signing out inside an organisation's page in the desktop app: what the shell takes for it, and what it forgets then.
 * The page's half is next-account-ui.ts, walked in scripts/ui-account.mjs; the two in the real app are
 * scripts/organisation-view-check.cjs.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();
const load = createRequire(import.meta.url);
// The shell's file asks for Electron's windows as it loads; none is opened here.
load.cache[load.resolve("electron")] = { exports: {}, loaded: true } as unknown as NodeJS.Module;
const { signedOutBy } = load("../../electron/installations.cjs") as { signedOutBy(cookie: { name: string } | undefined, cause: string, removed: boolean): boolean };
const { organisationWindows } = load("../../electron/organisation-windows.cjs") as { organisationWindows(options: Record<string, unknown>): { signedOut(id: string): Promise<void> } };
const { connectionStore } = load("../../electron/organisations.cjs") as { connectionStore(options: Record<string, unknown>): { add(c: Record<string, string>, token: string): Promise<{ id: string }>; list(): { id: string }[] } };
const { memoryKeychain } = load("../../electron/keychain.cjs") as { memoryKeychain(): { items: Map<string, string>; remove(id: string): Promise<void> } };

test("only the organisation's server ending the session counts as signing out, not a new session, a closed view or another cookie", () => {
  const who = { name: "agentbox_who" };
  assert.equal(signedOutBy(who, "expired-overwrite", true), true);
  for (const [cookie, cause, removed] of [[who, "overwrite", true], [who, "explicit", true], [who, "explicit", false], [who, "evicted", true], [who, "expired-overwrite", false], [{ name: "agentbox_ui" }, "expired-overwrite", true], [undefined, "expired-overwrite", true]] as const) {
    assert.equal(signedOutBy(cookie, cause, removed), false, `${cookie?.name} ${cause} ${removed}`);
  }
});

async function shell() {
  const keychain = memoryKeychain(), did: string[] = [];
  const store = connectionStore({ file: join(tempDir("sign-out-"), "organisations.json"), keychain });
  const add = (name: string) => store.add({ origin: `https://${name}.example`, name, identity: "web:dee", person: "Dee", role: "driver" }, `token-${name}`);
  const gone = await add("acme"), kept = await add("beta");
  const windows = organisationWindows({ store, personalOrigin: "http://127.0.0.1:7777", parentWindow: () => null, openOutside: () => {}, log: (line: string) => did.push(line), onConnectionsChanged: () => did.push("changed"),
    views: { close: (id: string) => did.push(`close ${id}`), redraw: async () => { did.push("redraw"); }, refreshCounts: async () => {} } });
  return { keychain, store, did, gone, kept, windows };
}

test("signed out there, the view, the token and the record go, the other organisation stays, and nothing is chosen for the person", async () => {
  const { keychain, store, did, gone, kept, windows } = await shell();
  await windows.signedOut(gone.id);
  assert.deepEqual(store.list().map(one => one.id), [kept.id]);
  assert.deepEqual([...keychain.items.values()], ["token-beta"]);
  assert.deepEqual(did, [`close ${gone.id}`, `organisations: left ${gone.id}`, "changed", "redraw"]);
  await windows.signedOut(gone.id);
  assert.equal(did.filter(one => one === "changed").length, 1, "a connection already gone changes nothing more");
});

test("a keychain that refuses is logged, and the connection stays in the list to be signed out of again", async () => {
  const { keychain, store, did, gone, windows } = await shell();
  keychain.remove = async () => { throw new Error("keychain locked"); };
  await windows.signedOut(gone.id);
  assert.equal(store.list().length, 2);
  assert.ok(did.some(line => line.includes("keychain locked")));
  assert.equal(did[0], `close ${gone.id}`);
  assert.equal(did.at(-1), "redraw", "the view is closed either way, and the column shows what is left");
});
