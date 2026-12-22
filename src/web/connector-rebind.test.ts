/**
 * A connector, a connector's key and an organisation connection's personal key are owned by roster id only (INV-3391).
 * The sign-in a request came by is not evidence of whose a record kept under that sign-in was: a sign-in can be re-bound
 * to another person, who would then see, use and remove the first one's things. A record whose owner cannot be proven
 * belongs to nobody. Here the sign-in `web:ada` was Ada's and is now Bo's; Ada keeps her chat door `feishu:ou_ada`, and
 * what is saved under her roster id `ada` stays hers. Invented ids only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { CustomConnectorStore } from "../host/custom-connectors.ts";
import { OrgConnectorStore, orgConnectorsPath } from "../host/org-connectors.ts";
import { Vault } from "../host/vault.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { appConnectorRoute, type AppConnectorRouteContext, type AppConnectorRouteDeps } from "./app-connector-routes.ts";
import { orgConnectorRoute, type OrgConnectorRouteContext } from "./org-connector-routes.ts";

useTempDirCleanup();

/** Who asks, as the server describes a request: the roster id it resolves to, and the sign-in it came by. */
const BO_ON_ADAS_OLD_SIGN_IN = { personId: "bo", identity: "web:ada", personalBoxId: "box-bo", visibleBoxIds: ["box-bo"] };
const ADA_FROM_HER_CHAT = { personId: "ada", identity: "feishu:ou_ada", personalBoxId: "box-ada", visibleBoxIds: ["box-ada"] };

function apps() {
  const dir = tempDir("connector-rebind-");
  const store = new CustomConnectorStore(dir);
  const vaultMap = new Map<string, { value: string; grants: { holder: string }[] }>([
    ["ADA_OLD_KEY", { value: "fake-old-token", grants: [{ holder: "principal:web:ada" }] }],
    ["ADA_KEY", { value: "fake-ada-token", grants: [{ holder: "principal:ada" }] }],
  ]);
  const deps: AppConnectorRouteDeps = {
    store,
    vault: {
      list: () => [...vaultMap.entries()].map(([id, v]) => ({ id, grants: v.grants })),
      heldValues: () => new Map([...vaultMap.entries()].map(([id, v]) => [id, v.value])),
      setSecret: ({ id, value, grants }) => { vaultMap.set(id, { value, grants: [...grants] }); },
      removeSecret: id => vaultMap.delete(id),
    },
    oauthProviders: () => [], oauthConnected: () => [], mcpStatuses: () => [],
    probe: async () => ({ ok: true, tools: [], overBudget: false, budget: 30 }),
  };
  // Kept under the sign-in while Ada held it (no box of anyone's now), and under her roster id since.
  const old = store.registerFromAskSecret({ secretId: "ADA_OLD_KEY", boxId: "box-old", ownerPrincipalId: "web:ada" });
  const hers = store.registerFromAskSecret({ secretId: "ADA_KEY", boxId: "box-old", ownerPrincipalId: "ada" });
  const call = async (route: string, body: Record<string, unknown>, who: typeof ADA_FROM_HER_CHAT) => {
    let status = 0;
    let payload: Record<string, unknown> = {};
    // The server's fields as they are passed today; a field the route no longer reads is ignored.
    const ctx = { route, locale: "en", role: "driver", isOrganisation: true, body: async () => body, send: (s: number, b: unknown) => { status = s; payload = b as Record<string, unknown>; }, ...who } as AppConnectorRouteContext;
    assert.equal(await appConnectorRoute(deps, ctx), true);
    return { status, payload };
  };
  return { store, old, hers, call };
}

test("a re-bound sign-in neither sees nor changes the first owner's connectors or keys; the roster id keeps its own", async () => {
  const { store, old, hers, call } = apps();
  const ids = async (who: typeof ADA_FROM_HER_CHAT) => ((await call("GET /api/apps", {}, who)).payload.connected as { id: string }[]).map(item => item.id);

  assert.deepEqual(await ids(BO_ON_ADAS_OLD_SIGN_IN), [], "Bo sees nothing of Ada's");
  assert.equal((await call("POST /api/apps/remove", { id: old.id }, BO_ON_ADAS_OLD_SIGN_IN)).status, 403, "nor removes what was kept under the sign-in");
  assert.equal((await call("POST /api/apps/custom", { secretId: "ADA_OLD_KEY", riskAcknowledged: true }, BO_ON_ADAS_OLD_SIGN_IN)).status, 403, "nor uses a key granted to the sign-in");
  assert.deepEqual(store.listVisible({ admin: false, principalId: "bo", identity: "web:ada", visibleBoxIds: [] } as never).map(item => item.id), []);

  // Ada keeps what is saved under her roster id, from any door; the record kept under the sign-in is nobody's now.
  assert.deepEqual(await ids(ADA_FROM_HER_CHAT), [hers.id]);
  assert.equal((await call("POST /api/apps/custom", { secretId: "ADA_KEY", riskAcknowledged: true }, ADA_FROM_HER_CHAT)).status, 200);
  assert.equal((await call("POST /api/apps/remove", { id: hers.id }, ADA_FROM_HER_CHAT)).status, 200);
  assert.equal(store.byId(old.id)?.ownerPrincipalId, "web:ada", "the unproven record is left as it is, for nobody");
});

test("an organisation connection's personal key saved under a re-bound sign-in is neither shown to nor removed by its new holder", async () => {
  const dir = tempDir("connector-rebind-");
  const binding = (principalId: string, secretId: string) => ({ principalId, boxId: "box-old", secretId, boundAt: "2026-12-01T10:00:00.000Z" });
  writeFileSync(orgConnectorsPath(dir), JSON.stringify({ items: [{
    id: "oc-1", name: "wiki", mode: "managed", visibility: { kind: "all_members" }, enabled: true, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z",
    memberBindings: { "web:ada": binding("web:ada", "org_member_old"), ada: binding("ada", "org_member_ada") },
  }] }));
  const store = new OrgConnectorStore(dir);
  const vault = new Vault(join(dir, "vault.json"), join(dir, "vault-audit.jsonl"));
  const call = async (route: string, who: Pick<OrgConnectorRouteContext, "personId">) => {
    let reply = { status: 0, body: {} as Record<string, any> };
    const ctx = { route, role: "driver", visibleBoxIds: [], body: async () => ({ id: "oc-1" }), send: (status: number, body: unknown) => { reply = { status, body: body as Record<string, any> }; },
      refusedAdmin: () => false, adminActRefused: () => false, log: () => {}, ...who } as OrgConnectorRouteContext;
    await orgConnectorRoute({ store, vault }, ctx);
    return reply;
  };

  assert.equal((await call("GET /api/org-connectors", BO_ON_ADAS_OLD_SIGN_IN)).body.items[0].hasSavedKey, false, "Bo has no saved key here");
  await call("POST /api/org-connectors/unbind", BO_ON_ADAS_OLD_SIGN_IN);
  assert.deepEqual(Object.keys(store.byId("oc-1")!.memberBindings).sort(), ["ada", "web:ada"], "and removes nobody's");

  assert.equal((await call("GET /api/org-connectors", ADA_FROM_HER_CHAT)).body.items[0].hasSavedKey, true, "Ada's key under her roster id is hers");
  await call("POST /api/org-connectors/unbind", ADA_FROM_HER_CHAT);
  assert.deepEqual(Object.keys(store.byId("oc-1")!.memberBindings), ["web:ada"], "she removes her own, and the unproven one stays nobody's");
});
