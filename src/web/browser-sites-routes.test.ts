/**
 * Settings → Sandboxes → Private sites the browser may open (INV-2368): an Admin's list, recorded
 * before it takes effect, checked whole, carried to the cluster, and refused to anyone else.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdminAct } from "../host/admin-ledger.ts";
import { BrowserSitesStore } from "../host/browser-sites-store.ts";
import { feedBrowserSites, withBrowserSites } from "../box/browser-sites-feed.ts";
import { browserSitesRoute, type BrowserSitesDeps } from "./browser-sites-routes.ts";

function fixture(admin = true, ledgerFails = false) {
  const home = mkdtempSync(join(tmpdir(), "browser-sites-"));
  const acts: AdminAct[] = [];
  const carried: (readonly string[])[] = [];
  let body: Record<string, unknown> = {};
  const deps: BrowserSitesDeps = {
    store: new BrowserSitesStore(home),
    record: act => { if (ledgerFails) throw new Error("disk full"); acts.push(act); },
    refusedAdmin: () => !admin,
    readJson: async () => body,
    backend: () => "kubernetes",
    changed: async sites => { carried.push(sites); },
    log: () => {},
  };
  return { home, deps, acts, carried, send: (next: Record<string, unknown>) => { body = next; }, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

test("an Admin sets the list: checked, recorded first, kept on disk, carried to the cluster and sent with every browser action", async () => {
  const f = fixture();
  try {
    assert.deepEqual((await browserSitesRoute("GET /api/browser-sites", f.deps))?.body, { sites: [], backend: "kubernetes", max: 64 }, "empty by default");
    f.send({ sites: ["Intranet.Example.com", "10.20.0.7/16", "intranet.example.com"] });
    const saved = await browserSitesRoute("POST /api/browser-sites", f.deps);
    assert.equal(saved?.status, 200);
    assert.deepEqual((saved!.body as { sites: string[] }).sites, ["intranet.example.com", "10.20.0.0/16"]);
    assert.deepEqual(f.acts, [{ act: "box.browser-sites", before: "", after: "intranet.example.com, 10.20.0.0/16" }]);
    assert.deepEqual(f.carried, [["intranet.example.com", "10.20.0.0/16"]]);
    assert.deepEqual(new BrowserSitesStore(f.home).list(), ["intranet.example.com", "10.20.0.0/16"], "on disk, for the next start");
    assert.deepEqual(JSON.parse(readFileSync(join(f.home, "browser-sites.json"), "utf8")), { sites: ["intranet.example.com", "10.20.0.0/16"] });
    feedBrowserSites(() => f.deps.store.list());
    assert.deepEqual(withBrowserSites({ op: "open" }), { op: "open", browserSites: ["intranet.example.com", "10.20.0.0/16"] });
    feedBrowserSites(undefined);
    assert.deepEqual(withBrowserSites({ op: "open" }), { op: "open" }, "a process that holds no list sends none");
  } finally {
    f.cleanup();
  }
});

test("an entry no list may hold refuses the whole save, in words, and nothing changes", async () => {
  const f = fixture();
  try {
    for (const [entry, code] of [["169.254.169.254", "browser-site-never"], ["host.docker.internal", "browser-site-never"], ["127.0.0.0/8", "browser-site-never"], ["*.corp.example", "browser-site-invalid"]] as const) {
      f.send({ sites: ["intranet.example.com", entry] });
      const refused = await browserSitesRoute("POST /api/browser-sites", f.deps);
      assert.equal(refused?.status, 400, entry);
      assert.equal((refused!.body as { code: string }).code, code, entry);
    }
    f.send({ sites: Array.from({ length: 65 }, (_, i) => `site${i}.example`) });
    assert.equal(((await browserSitesRoute("POST /api/browser-sites", f.deps))!.body as { code: string }).code, "browser-sites-too-many");
    assert.deepEqual(f.deps.store.list(), []);
    assert.deepEqual(f.acts, [], "nothing recorded for a refused save");
  } finally {
    f.cleanup();
  }
});

test("someone who is not an Admin can neither read nor change the list, and a list that cannot be recorded is not set", async () => {
  const member = fixture(false);
  try {
    member.send({ sites: ["intranet.example.com"] });
    assert.deepEqual(await browserSitesRoute("POST /api/browser-sites", member.deps), { status: 0, body: null }, "refused (the refusal was already sent)");
    assert.deepEqual(await browserSitesRoute("GET /api/browser-sites", member.deps), { status: 0, body: null });
    assert.deepEqual(member.deps.store.list(), []);
    assert.deepEqual(member.acts, []);
  } finally {
    member.cleanup();
  }
  const full = fixture(true, true);
  try {
    full.send({ sites: ["intranet.example.com"] });
    const refused = await browserSitesRoute("POST /api/browser-sites", full.deps);
    assert.equal(refused?.status, 503);
    assert.deepEqual(full.deps.store.list(), [], "no line, no change");
    assert.deepEqual(full.carried, []);
  } finally {
    full.cleanup();
  }
});
