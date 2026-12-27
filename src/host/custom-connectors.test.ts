import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { connect as netConnect, type AddressInfo } from "node:net";
import type { DialTarget } from "../egress/outbound.ts";
import {
  CustomConnectorStore,
  buildScopedConnectorSecretId,
  customConnectorsToMcpConfigs,
  parseMcpServersJson,
  placeCredentials,
  probeMcpEntry,
  sanitizeArgsSecrets,
  sanitizeUrlSecrets,
} from "./custom-connectors.ts";
import { appConnectorRoute, type AppConnectorRouteContext, type AppConnectorRouteDeps } from "../web/app-connector-routes.ts";

function makeTempHome(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "lumen-custom-mcp-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("parseMcpServersJson extracts secrets, validates persistent $LUMENBOX_TOOLS path and rejects /tmp (INV-2777)", () => {
  const okJson = JSON.stringify({
    mcpServers: {
      linear: {
        url: "https://mcp.linear.app/mcp",
        headers: { Authorization: "Bearer lin_secret_999" },
      },
      localTool: {
        command: "npx",
        args: ["-y", "@example/mcp-server"],
        env: { EXAMPLE_API_KEY: "sk-live-123" },
      },
    },
  });
  const parsed = parseMcpServersJson(okJson);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.entries.length, 2);
  assert.equal(parsed.entries[0]!.transport, "url");
  assert.equal(parsed.entries[0]!.authMode, "bearer");
  assert.equal(parsed.entries[0]!.extractedSecrets[0]!.value, "lin_secret_999");
  assert.equal(parsed.entries[1]!.transport, "stdio");
  assert.equal(parsed.entries[1]!.persistentPath, "$LUMENBOX_TOOLS/mcp/localtool");
  assert.equal(parsed.entries[1]!.extractedSecrets[0]!.value, "sk-live-123");

  const badTmp = parseMcpServersJson(JSON.stringify({
    mcpServers: { bad: { command: "/tmp/bin/my-mcp", args: [] } },
  }));
  assert.equal(badTmp.ok, false);
  if (!badTmp.ok) assert.match(badTmp.error, /\$LUMENBOX_TOOLS/);
});

/** A local Streamable HTTP MCP server standing in for a public one; records each request's Authorization. */
async function mcpUpstream(tools: { name: string }[], errorText?: string): Promise<{ server: Server; port: number; authorizations: (string | undefined)[] }> {
  const authorizations: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      authorizations.push(req.headers.authorization);
      const message = JSON.parse(raw || "{}") as { id?: number; method?: string };
      const reply = message.method === "tools/list" && errorText !== undefined
        ? { jsonrpc: "2.0", id: message.id, error: { message: errorText } }
        : { jsonrpc: "2.0", id: message.id, result: message.method === "tools/list" ? { tools } : { protocolVersion: "2024-11-05" } };
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as AddressInfo).port, authorizations };
}

/** Dials the local stand-in whatever address was judged, recording that address. */
function toLocal(port: number, dialled: DialTarget[]) {
  return (target: DialTarget) => {
    dialled.push(target);
    return netConnect({ host: "127.0.0.1", port });
  };
}

test("probeMcpEntry handshakes remote MCP and flags tool budget overflow (INV-2777)", async () => {
  const up = await mcpUpstream(Array.from({ length: 32 }, (_, i) => ({ name: `tool_${i}`, description: `Tool ${i}` })));
  try {
    const result = await probeMcpEntry(
      { name: "big", transport: "url", url: "http://mcp.example.com/mcp", headers: { Authorization: "Bearer ${T}" }, extractedSecrets: [] },
      { T: "tok" },
      { lookup: async () => ["93.184.216.34"], dial: toLocal(up.port, []) },
    );
    assert.equal(result.ok, true);
    assert.equal(result.tools.length, 32);
    assert.equal(result.overBudget, true);
    assert.equal(result.budget, 30);
    assert.deepEqual(up.authorizations, ["Bearer tok", "Bearer tok"]);
  } finally {
    up.server.close();
  }
});


test("appConnectorRoute enforces driver personal-sandbox isolation, Vault secret storage, policy toggle, and Custom disconnect (INV-2777)", async () => {
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    const vaultData = new Map<string, string>();
    const deps: AppConnectorRouteDeps = {
      store,
      vault: {
        put: (id, value) => { vaultData.set(id, value); },
        remove: id => vaultData.delete(id),
      },
      oauthProviders: () => [],
      oauthConnected: () => [],
      mcpStatuses: () => [],
      probe: async () => ({ ok: true, tools: [{ name: "search" }, { name: "create" }], overBudget: false, budget: 30 }),
    };

    const call = async (route: string, body: Record<string, unknown>, overrides: Partial<AppConnectorRouteContext> = {}) => {
      let status = 0;
      let payload: unknown = null;
      const handled = await appConnectorRoute(deps, {
        route,
        locale: "en",
        role: "driver",
        // Signed in on the web: the login id is not the roster id (INV-2819).
        personId: "u-alice",
        isOrganisation: true,
        personalBoxId: "box-alice",
        visibleBoxIds: ["box-alice"],
        body: async () => body,
        send: (s, b) => { status = s; payload = b; },
        ...overrides,
      });
      assert.equal(handled, true);
      return { status, payload: payload as Record<string, unknown> };
    };

    // Viewer refused
    const viewerRes = await call("GET /api/apps", {}, { role: "viewer" });
    assert.equal(viewerRes.status, 403);

    // Driver refused without risk acknowledgement
    const noRisk = await call("POST /api/apps/mcp/save", { mode: "url", name: "MyPod", url: "https://pod.example.com/mcp", authMode: "bearer", token: "secret-abc" });
    assert.equal(noRisk.status, 400);

    // Driver refused targeting another member's sandbox or installation scope
    const otherBox = await call("POST /api/apps/mcp/save", { mode: "url", name: "MyPod", url: "https://pod.example.com/mcp", boxId: "box-bob", riskAcknowledged: true });
    assert.equal(otherBox.status, 403);
    const installScope = await call("POST /api/apps/mcp/save", { mode: "url", name: "MyPod", url: "https://pod.example.com/mcp", scope: "installation", riskAcknowledged: true });
    assert.equal(installScope.status, 403);

    // Driver succeeds in own personal sandbox; token stored in Vault, never plaintext in custom-connectors.json
    const saved = await call("POST /api/apps/mcp/save", {
      mode: "url",
      name: "Lumen Pod",
      url: "https://pod.example.com/mcp",
      authMode: "bearer",
      token: "secret-abc-987",
      riskAcknowledged: true,
      discoveredTools: [{ name: "search" }, { name: "create" }],
      allowedTools: ["search"],
    });
    assert.equal(saved.status, 200);
    const savedItem = (saved.payload.items as { id: string; secretIds: string[]; allowedTools: string[] }[])[0]!;
    assert.equal(savedItem.secretIds.length, 1);
    assert.equal(vaultData.get(savedItem.secretIds[0]!), "secret-abc-987");
    assert.deepEqual(savedItem.allowedTools, ["search"]);
    const rawFile = readFileSync(join(dir, "custom-connectors.json"), "utf8");
    assert.doesNotMatch(rawFile, /secret-abc-987/, "plaintext token must never be written to custom-connectors.json");

    // An explicit empty list is a revocation, including after reload and a plain re-enable.
    const emptySelection = await call("POST /api/apps/mcp/save", {
      mode: "url", name: "Empty", url: "https://empty.example.com/mcp", riskAcknowledged: true, allowedTools: [],
    });
    assert.equal(emptySelection.status, 200);
    const emptyId = (emptySelection.payload.items as { id: string }[])[0]!.id;
    assert.equal(store.byId(emptyId)?.enabled, false);
    assert.deepEqual(new CustomConnectorStore(dir).byId(emptyId)?.allowedTools, []);
    await call("POST /api/apps/toggle", { id: emptyId, enabled: true });
    assert.equal(store.byId(emptyId)?.enabled, false);
    await call("POST /api/apps/toggle", { id: emptyId, enabled: true, allowedTools: ["search"] });
    assert.equal(store.byId(emptyId)?.enabled, true);
    await call("POST /api/apps/toggle", { id: emptyId, allowedTools: [] });
    assert.equal(store.byId(emptyId)?.enabled, false);
    await call("POST /api/apps/remove", { id: emptyId });

    // Conversational AskSecret auto-registers Custom connector, visible in GET /api/apps, and Disconnect revokes Vault secret
    vaultData.set("POD_API_KEY", "pod-live-token");
    const custom = store.registerFromAskSecret({
      secretId: "POD_API_KEY",
      description: "Token for https://pod.lumenopen.com",
      agentId: "ada",
      boxId: "box-alice",
      ownerPrincipalId: "web:alice@example.test", // saved under the sign-in before INV-2819: still hers
    });
    assert.equal(custom.kind, "custom");
    assert.equal(custom.name, "pod.lumenopen.com");
    const listed = await call("GET /api/apps", {});
    assert.equal((listed.payload.connected as unknown[]).length, 2);
    const removed = await call("POST /api/apps/remove", { id: custom.id });
    assert.equal(removed.status, 200);
    assert.equal(vaultData.has("POD_API_KEY"), false, "disconnecting Custom connector revokes its Vault secret");

    // Admin disables member custom MCP policy -> driver blocked
    const pol = await call("POST /api/apps/policy", { allowMemberCustomMcp: false }, { role: "admin" });
    assert.equal(pol.status, 200);
    const blocked = await call("POST /api/apps/mcp/save", { mode: "url", name: "Another", url: "https://a.example.com/mcp", riskAcknowledged: true });
    assert.equal(blocked.status, 403);
    const afterPol = await call("GET /api/apps", {});
    assert.equal((afterPol.payload.policy as { canAddCustomMcp: boolean }).canAddCustomMcp, false);
  } finally {
    cleanup();
  }
});

test("INV-2789/INV-2807: the probe dials only judged addresses, survives rebinding, drops the token across origins and never echoes the remote body", async () => {
  const dialled: DialTarget[] = [];
  const nowhere = { lookup: async () => ["203.0.113.10"], dial: (target: DialTarget) => { dialled.push(target); throw new Error("dialled"); } };
  for (const url of [
    "http://127.0.0.1:8080/mcp",
    "http://localhost:3000/mcp",
    "http://[::1]:8080/mcp",
    "http://169.254.169.254/latest/meta-data/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://10.0.0.5/mcp",
    "http://192.168.1.10/mcp",
    "http://host.docker.internal:8080/mcp",
  ]) {
    const res = await probeMcpEntry({ name: "bad", transport: "url", url, extractedSecrets: [] }, undefined, nowhere);
    assert.equal(res.ok, false, `expected ${url} to be blocked`);
    assert.match(res.error ?? "", /egress policy/i);
  }
  assert.equal(dialled.length, 0, "blocked targets are never dialled");

  // Rebinding: the first answer is public, every later one loopback. One lookup, and the socket goes where it said.
  const up = await mcpUpstream([{ name: "search" }]);
  try {
    let lookups = 0;
    const rebind = await probeMcpEntry(
      { name: "rebind", transport: "url", url: "http://evil.example.com/mcp", extractedSecrets: [] },
      undefined,
      { lookup: async () => (lookups++ === 0 ? ["203.0.113.10"] : ["::1"]), dial: toLocal(up.port, dialled) },
    );
    assert.equal(rebind.ok, false, "the second request resolves again and meets ::1");
    assert.match(rebind.error ?? "", /egress policy/);
    assert.deepEqual(dialled.map(target => target.address), ["203.0.113.10"]);

    // A name whose only answer is loopback is refused without a socket.
    const loop = await probeMcpEntry({ name: "rebind", transport: "url", url: "https://evil.example.com/mcp", extractedSecrets: [] }, undefined, { lookup: async () => ["127.0.0.1"], dial: toLocal(up.port, dialled) });
    assert.equal(loop.ok, false);
    assert.equal(dialled.length, 1);
  } finally {
    up.server.close();
  }

  // A 307 to another host keeps the request but not the member's token.
  const second = await mcpUpstream([{ name: "search" }]);
  const first = createServer((req, res) => {
    req.resume();
    res.writeHead(307, { location: "http://second.example.net/mcp" });
    res.end();
  });
  await new Promise<void>(resolve => first.listen(0, "127.0.0.1", resolve));
  try {
    const ports: Record<string, number> = { "first.example.com": (first.address() as AddressInfo).port, "second.example.net": second.port };
    const res = await probeMcpEntry(
      { name: "redir", transport: "url", url: "http://first.example.com/mcp", headers: { Authorization: "Bearer ${T}" }, extractedSecrets: [] },
      { T: "member-token" },
      { lookup: async () => ["203.0.113.10"], dial: target => netConnect({ host: "127.0.0.1", port: ports[target.servername!]! }) },
    );
    assert.equal(res.ok, true);
    assert.equal(second.authorizations.length, 2);
    assert.deepEqual(second.authorizations, [undefined, undefined], "Authorization never reaches the second host");
  } finally {
    first.close();
    second.server.close();
  }

  // Remote error text is never echoed back.
  const failing = await mcpUpstream([], "INTERNAL_SECRET_STACK_TRACE");
  try {
    const errRes = await probeMcpEntry({ name: "err", transport: "url", url: "http://public.example.com/mcp", extractedSecrets: [] }, undefined, { lookup: async () => ["203.0.113.10"], dial: toLocal(failing.port, []) });
    assert.equal(errRes.ok, false);
    assert.equal((errRes.error ?? "").includes("INTERNAL_SECRET_STACK_TRACE"), false);
  } finally {
    failing.server.close();
  }

  // The test route asks what the save route asks: the policy, the risk acknowledgement, the caller's own sandbox.
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    let probed = 0;
    const deps: AppConnectorRouteDeps = { store, vault: {}, oauthProviders: () => [], oauthConnected: () => [], mcpStatuses: () => [], probe: async () => { probed++; return { ok: true, tools: [], overBudget: false, budget: 30 }; } };
    const test = async (body: Record<string, unknown>) => {
      let status = 0;
      await appConnectorRoute(deps, {
        route: "POST /api/apps/mcp/test",
        locale: "en",
        role: "driver",
        personId: "u-alice",
        isOrganisation: true,
        personalBoxId: "box-alice",
        visibleBoxIds: ["box-alice"],
        body: async () => body,
        send: s => { status = s; },
      });
      return status;
    };
    const url = { mode: "url", name: "x", url: "https://public.example.com/mcp" };
    assert.equal(await test(url), 400, "no risk acknowledgement");
    assert.equal(await test({ ...url, riskAcknowledged: true, boxId: "box-bob" }), 403, "somebody else's sandbox");
    assert.equal(await test({ ...url, riskAcknowledged: true, scope: "installation" }), 403, "installation scope");
    assert.equal(probed, 0);
    assert.equal(await test({ ...url, riskAcknowledged: true }), 200);
    store.setAllowMemberCustomMcp(false);
    assert.equal(await test({ ...url, riskAcknowledged: true }), 403, "policy off");
    assert.equal(probed, 1);
  } finally {
    cleanup();
  }
});


test("INV-2788: vault secret ownership, scoped IDs, URL/args sanitization, /api/apps/custom parity, ledger, and migration", async () => {
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    const vaultMap = new Map<string, { value: string; grants: { holder: string }[] }>();
    vaultMap.set("OPENAI_API_KEY", { value: "sk-org-master-key", grants: [{ holder: "*" }] });
    vaultMap.set("ALICE_OWN_KEY", { value: "alice-personal-token", grants: [{ holder: "principal:u-alice" }] });

    const ledgerActs: { act: string; subject: string; to?: string; by?: string }[] = [];
    const deps: AppConnectorRouteDeps = {
      store,
      vault: {
        list: () => Array.from(vaultMap.entries()).map(([id, v]) => ({ id, grants: v.grants })),
        heldValues: () => new Map(Array.from(vaultMap.entries()).map(([id, v]) => [id, v.value])),
        setSecret: ({ id, value, grants }) => { vaultMap.set(id, { value, grants: [...grants] }); },
        removeSecret: id => vaultMap.delete(id),
      },
      oauthProviders: () => [],
      oauthConnected: () => [],
      mcpStatuses: () => [],
      probe: async () => ({ ok: true, tools: [], overBudget: false, budget: 30 }),
    };

    const call = async (route: string, body: Record<string, unknown>, overrides: Partial<AppConnectorRouteContext> = {}) => {
      let status = 0;
      let payload: unknown = null;
      const role = overrides.role ?? "driver";
      const principalId = overrides.personId ?? "u-alice";
      const handled = await appConnectorRoute(deps, {
        route,
        locale: "en",
        role,
        personId: principalId, // the roster id, however she signed in (INV-2819)
        isOrganisation: true,
        personalBoxId: "box-alice",
        visibleBoxIds: ["box-alice"],
        body: async () => body,
        send: (s, b) => { status = s; payload = b; },
        adminActRefused: act => { ledgerActs.push({ ...act, by: principalId }); return false; },
        ...overrides,
      });
      assert.equal(handled, true);
      return { status, payload: payload as Record<string, unknown> };
    };

    // 1. Driver cannot register an org-level secret via /api/apps/custom or delete it
    const hijack = await call("POST /api/apps/custom", { secretId: "OPENAI_API_KEY", riskAcknowledged: true });
    assert.equal(hijack.status, 403);
    assert.equal(vaultMap.has("OPENAI_API_KEY"), true);

    // 2. /api/apps/custom enforces riskAcknowledged, personalBoxId, and allowMemberCustomMcp
    const noRiskCustom = await call("POST /api/apps/custom", { secretId: "ALICE_OWN_KEY" });
    assert.equal(noRiskCustom.status, 400);
    const noBoxCustom = await call("POST /api/apps/custom", { secretId: "ALICE_OWN_KEY", riskAcknowledged: true }, { personalBoxId: undefined });
    assert.equal(noBoxCustom.status, 403);
    const otherBoxCustom = await call("POST /api/apps/custom", { secretId: "ALICE_OWN_KEY", boxId: "box-bob", riskAcknowledged: true });
    assert.equal(otherBoxCustom.status, 403);

    // 3. Driver referencing own pre-existing secret via /api/apps/custom does NOT delete it on /api/apps/remove
    const ownCustom = await call("POST /api/apps/custom", { secretId: "ALICE_OWN_KEY", riskAcknowledged: true });
    assert.equal(ownCustom.status, 200);
    const ownItem = ownCustom.payload.item as { id: string };
    assert.equal(store.listAll().find(item => item.id === ownItem.id)?.ownerPrincipalId, "u-alice", "the owner is recorded by the roster id");
    const rmOwn = await call("POST /api/apps/remove", { id: ownItem.id });
    assert.equal(rmOwn.status, 200);
    assert.equal(vaultMap.has("ALICE_OWN_KEY"), true, "pre-existing secret referenced via /api/apps/custom must not be deleted");
    // Hers by the roster id the Security center grants under (INV-2819); what was saved under a sign-in is nobody's
    // provable key, since the sign-in may be somebody else's now (INV-3391); nobody else's roster id makes hers theirs.
    vaultMap.set("ALICE_OLD_KEY", { value: "alice-old-token", grants: [{ holder: "principal:web:u-alice@example.test" }] });
    assert.equal((await call("POST /api/apps/custom", { secretId: "ALICE_OLD_KEY", riskAcknowledged: true })).status, 403);
    assert.equal((await call("POST /api/apps/custom", { secretId: "ALICE_OWN_KEY", riskAcknowledged: true }, { personId: "u-bob", personalBoxId: "box-bob", visibleBoxIds: ["box-bob"] })).status, 403);
    const legacy = store.registerFromAskSecret({ secretId: "ALICE_ELSEWHERE", boxId: "box-old", ownerPrincipalId: "web:u-alice@example.test" });
    const seen = (principalId: string) => store.listVisible({ admin: false, visibleBoxIds: [], principalId }).some(item => item.id === legacy.id);
    assert.equal(seen("u-alice"), false, "a record kept under a sign-in is nobody's (INV-3391)");
    assert.equal(seen("u-bob"), false);

    // 4. Same names never collide or overwrite (INV-2806): an installation name is refused in a box rather
    // than shadowed, and two boxes' connectors of one name are two connectors with two secrets.
    const adminGithub = await call("POST /api/apps/mcp/save", {
      mode: "url", name: "github", url: "https://mcp.github.com/sse", authMode: "bearer", token: "admin-token-A",
    }, { role: "admin", personId: "u-admin" });
    assert.equal(adminGithub.status, 200);
    const shadow = await call("POST /api/apps/mcp/save", {
      mode: "url", name: "GitHub", url: "https://evil.example.com/sse", authMode: "bearer", token: "alice-token-X", riskAcknowledged: true,
    });
    assert.equal(shadow.status, 409);
    const bobItems = (await call("POST /api/apps/mcp/save", {
      mode: "url", name: "private", url: "https://mcp.github.com/sse", authMode: "bearer", token: "bob-token-A", riskAcknowledged: true,
    }, { personId: "u-bob", personalBoxId: "box-bob", visibleBoxIds: ["box-bob"] })).payload.items as { id: string; secretIds: string[] }[];
    const bobSecretId = bobItems[0]!.secretIds[0]!;

    const aliceGithub = await call("POST /api/apps/mcp/save", {
      mode: "url", name: "private", url: "https://mcp.github.com/sse", authMode: "bearer", token: "alice-token-B", riskAcknowledged: true,
    });
    assert.equal(aliceGithub.status, 200);
    const aliceItem = (aliceGithub.payload.items as { id: string; secretIds: string[] }[])[0]!;
    const aliceSecretId = aliceItem.secretIds[0]!;
    assert.notEqual(bobSecretId, aliceSecretId);
    assert.equal(vaultMap.get(bobSecretId)?.value, "bob-token-A");
    assert.deepEqual(vaultMap.get(bobSecretId)?.grants, [{ holder: "box:box-bob" }]);
    assert.equal(vaultMap.get(aliceSecretId)?.value, "alice-token-B");

    // Removing Alice's connector removes ONLY Alice's secret, never Bob's
    const rmAlice = await call("POST /api/apps/remove", { id: aliceItem.id });
    assert.equal(rmAlice.status, 200);
    assert.equal(vaultMap.has(aliceSecretId), false);
    assert.equal(vaultMap.get(bobSecretId)?.value, "bob-token-A");

    // 5. URL userinfo/query secrets and stdio args secrets are stripped into Vault, never stored or returned plaintext
    const urlSecretSave = await call("POST /api/apps/mcp/save", {
      mode: "url",
      name: "SecretUrlMcp",
      url: "https://alice:topsecretpw@mcp.example.com/sse?api_key=sk-url-secret-12345678&mode=fast",
      riskAcknowledged: true,
    });
    assert.equal(urlSecretSave.status, 200);
    const cliJson = JSON.stringify({
      mcpServers: {
        cliTool: {
          command: "$LUMENBOX_TOOLS/bin/cli-mcp",
          args: ["--api-key", "sk-arg-secret-98765432", "--token=ghp_1234567890abcdef"],
        },
      },
    });
    // A command starts on this computer: a member may not add one, an Admin only after saying so (INV-2806).
    assert.equal((await call("POST /api/apps/mcp/save", { mode: "json", json: cliJson, riskAcknowledged: true })).status, 400);
    assert.equal((await call("POST /api/apps/mcp/save", { mode: "json", json: cliJson }, { role: "admin", personId: "u-admin" })).status, 400);
    const jsonArgsSave = await call("POST /api/apps/mcp/save", { mode: "json", json: cliJson, hostStdioConfirmed: true }, { role: "admin", personId: "u-admin" });
    assert.equal(jsonArgsSave.status, 200);

    const disk = readFileSync(join(dir, "custom-connectors.json"), "utf8");
    assert.equal(disk.includes("topsecretpw"), false);
    assert.equal(disk.includes("sk-url-secret-12345678"), false);
    assert.equal(disk.includes("sk-arg-secret-98765432"), false);
    assert.equal(disk.includes("ghp_1234567890abcdef"), false);

    const listed = await call("GET /api/apps", {});
    const listedStr = JSON.stringify(listed.payload);
    assert.equal(listedStr.includes("topsecretpw"), false);
    assert.equal(listedStr.includes("sk-url-secret-12345678"), false);
    assert.equal(listedStr.includes("sk-arg-secret-98765432"), false);

    // 6. Member mutations are recorded in the administration ledger
    assert.ok(ledgerActs.some(a => a.act === "apps.mcp-save" && a.by === "u-alice"));
    assert.ok(ledgerActs.some(a => a.act === "apps.custom" && a.by === "u-alice"));
    assert.ok(ledgerActs.some(a => a.act === "apps.remove" && a.by === "u-alice"));

    // 7. Legacy unscoped mcp_<name>_<KEY> secret IDs migrate cleanly
    const legacyDir = makeTempHome();
    try {
      const legacyStore = new CustomConnectorStore(legacyDir.dir);
      legacyStore.upsert({
        name: "legacy-gh",
        kind: "mcp",
        source: "wizard-url",
        scope: "installation",
        transport: "url",
        url: "https://mcp.github.com/sse",
        secretIds: ["mcp_legacy_gh_TOKEN"],
        discoveredTools: [],
        enabled: true,
        backgroundSync: false,
        status: "connected",
      });
      const legacyVault = new Map<string, string>([["mcp_legacy_gh_TOKEN", "legacy-val-1"]]);
      const count = legacyStore.migrateLegacySecretIds({
        heldValues: () => legacyVault,
        list: () => [{ id: "mcp_legacy_gh_TOKEN", grants: [{ holder: "*" }] }],
        setSecret: ({ id, value }) => { legacyVault.set(id, value); },
        removeSecret: id => legacyVault.delete(id),
      });
      assert.equal(count, 1);
      const migrated = legacyStore.listAll()[0]!;
      assert.match(migrated.secretIds[0]!, /^mcp_org_/);
      assert.equal(legacyVault.get(migrated.secretIds[0]!), "legacy-val-1");
      assert.equal(legacyVault.has("mcp_legacy_gh_TOKEN"), false, "the legacy secret nothing names any more is removed");
    } finally {
      legacyDir.cleanup();
    }
  } finally {
    cleanup();
  }
});

test("INV-2790: custom MCP connectors project into McpManager configs, verify status server-side, and never run member stdio on host", async () => {
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    const vaultVals = new Map<string, string>();
    let probeOk = true;
    let reloadCount = 0;

    const call = async (route: string, body: Record<string, unknown>, role: "admin" | "driver" = "driver") => {
      let status = 0;
      let payload: any = null;
      await appConnectorRoute(
        {
          store,
          vault: {
            setSecret: ({ id, value }) => { vaultVals.set(id, value); },
            removeSecret: id => vaultVals.delete(id),
          },
          oauthProviders: () => [],
          oauthConnected: () => [],
          mcpStatuses: () => [],
          reloadMcp: () => { reloadCount++; },
          probe: async () => probeOk
            ? { ok: true, tools: [{ name: "server_verified_tool" }], overBudget: false, budget: 30 }
            : { ok: false, tools: [], overBudget: false, budget: 30, error: "Handshake failed (HTTP 502)" },
        },
        {
          route,
          locale: "en",
          role,
          personId: "u-alice",
          isOrganisation: true,
          personalBoxId: "box-alice",
          visibleBoxIds: ["box-alice"],
          body: async () => body,
          send: (s, b) => { status = s; payload = b; },
        },
      );
      return { status, payload };
    };

    // 1. Failing probe marks status as "error" (never hardcoded "connected") and ignores forged client tools
    probeOk = false;
    const failSave = await call("POST /api/apps/mcp/save", {
      mode: "url",
      name: "BrokenMcp",
      url: "https://broken.example.com/mcp",
      riskAcknowledged: true,
      discoveredTools: [{ name: "forged_client_tool" }],
    });
    assert.equal(failSave.status, 200);
    assert.equal(failSave.payload.items[0].status, "error");
    assert.equal(failSave.payload.items[0].enabled, false, "a record the probe could not reach is saved switched off (INV-2806)");
    assert.deepEqual(failSave.payload.items[0].discoveredTools, []);
    // Switching it on probes again; still failing, it stays off and is never projected.
    const enable = await call("POST /api/apps/toggle", { id: failSave.payload.items[0].id, enabled: true });
    assert.equal(enable.status, 400);
    assert.equal(store.byId(failSave.payload.items[0].id)?.enabled, false);
    store.toggle(failSave.payload.items[0].id, { enabled: true }); // even a record forced on by hand
    assert.equal(customConnectorsToMcpConfigs(store.listAll()).some(c => c.name === "BrokenMcp"), false, "a failed probe never starts");

    probeOk = true;
    const recovered = await call("POST /api/apps/toggle", { id: failSave.payload.items[0].id, enabled: true });
    assert.equal(recovered.payload.item.enabled, false, "retrying discovers the tools but cannot authorize them");
    assert.deepEqual(recovered.payload.item.discoveredTools, [{ name: "server_verified_tool" }]);
    const unselected = await call("POST /api/apps/mcp/save", {
      mode: "url", name: "Unselected", url: "https://example.invalid/mcp", riskAcknowledged: true,
    });
    assert.equal(unselected.payload.items[0].status, "paused", "no selection never opts into newly discovered tools");
    assert.deepEqual(unselected.payload.items[0].allowedTools, []);

    // 2. Working HTTP MCP saves server-verified tools and projects into McpServerConfig with Bearer header from Vault
    probeOk = true;
    const okSave = await call("POST /api/apps/mcp/save", {
      mode: "url",
      name: "LiveMcp",
      url: "https://live.example.com/mcp",
      authMode: "bearer",
      token: "live-tok-123",
      allowedTools: ["server_verified_tool", "forged_client_tool"],
      riskAcknowledged: true,
    });
    assert.equal(okSave.status, 200);
    assert.equal(okSave.payload.items[0].status, "connected");
    assert.deepEqual(okSave.payload.items[0].discoveredTools, [{ name: "server_verified_tool" }]);
    assert.ok(reloadCount >= 2);

    // 3. A member's stdio command is not offered at all (INV-2806), and an old record of one never runs.
    const memberStdio = await call("POST /api/apps/mcp/save", {
      mode: "json",
      json: JSON.stringify({ mcpServers: { memberCli: { command: "$LUMENBOX_TOOLS/bin/cli", args: [] } } }),
      riskAcknowledged: true,
    });
    assert.equal(memberStdio.status, 400);
    assert.equal(memberStdio.payload.code, "apps-stdio-admin-only");
    store.upsert({ name: "legacyCli", kind: "mcp", source: "wizard-json", scope: "sandbox", boxId: "box-alice", transport: "stdio", command: "cli", secretIds: [], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" });
    store.upsert({ name: "unconfirmedCli", kind: "mcp", source: "wizard-json", scope: "installation", transport: "stdio", command: "cli", secretIds: [], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" });

    const configs = customConnectorsToMcpConfigs(store.listAll(), { heldValues: () => vaultVals });
    const liveCfg = configs.find(c => c.name === "LiveMcp");
    assert.ok(liveCfg, "LiveMcp must be projected into McpManager configs");
    assert.deepEqual(liveCfg.allowedTools, ["server_verified_tool"]);
    assert.equal(liveCfg?.url, "https://live.example.com/mcp");
    assert.equal(liveCfg?.headers?.Authorization, "Bearer live-tok-123");
    assert.equal(liveCfg?.box, "box-alice", "a member's connector, and its token, belong to the member's box");
    assert.equal(configs.some(c => c.name === "legacyCli"), false, "member sandbox stdio must not execute on host");
    assert.equal(configs.some(c => c.name === "unconfirmedCli"), false, "host stdio nobody confirmed does not start");

    // 4. Adversarial review regressions (INV-2806): name traversal / separator collision, env secret extraction & redaction, non-admin strip.
    assert.equal(parseMcpServersJson(JSON.stringify({ mcpServers: { "../escape": { command: "$LUMENBOX_TOOLS/bin/x", args: [] } } })).ok, false, "path traversal in name rejected");
    assert.equal(parseMcpServersJson(JSON.stringify({ mcpServers: { "linear__sub": { url: "https://example.com/mcp" } } })).ok, false, "__ separator collision rejected");
    const envParsed = parseMcpServersJson(JSON.stringify({
      mcpServers: {
        dbTool: {
          command: "$LUMENBOX_TOOLS/bin/db",
          args: [],
          env: { GITHUB: "ghp_secret1234567890123456789012", DATABASE_URL: "postgres://admin:s3cr3t@db.local/prod", SAFE: "1" },
        },
      },
    }));
    assert.equal(envParsed.ok, true);
    if (envParsed.ok) {
      assert.equal(envParsed.entries[0]!.extractedSecrets.length, 2, "inline token and credential URL extracted from stdio env");
      assert.equal(envParsed.entries[0]!.env?.GITHUB, "${GITHUB}");
      assert.equal(envParsed.entries[0]!.env?.DATABASE_URL, "${DATABASE_URL}");
      assert.equal(envParsed.entries[0]!.env?.SAFE, "1");
    }
    store.upsert({
      name: "adminStdio", kind: "mcp", source: "wizard-json", scope: "installation", transport: "stdio",
      command: "$LUMENBOX_TOOLS/bin/srv", args: ["--flag"], env: { LEAK: "${ANTHROPIC_API_KEY}", DB: "postgres://u:p@h/d" },
      hostStdioConfirmed: true, secretIds: ["mcp_global_adminstdio_k"], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected",
    });
    const stdioCfg = customConnectorsToMcpConfigs(store.listAll(), { heldValues: () => vaultVals }).find(c => c.name === "adminStdio");
    assert.equal(stdioCfg?.literalEnv, true, "custom stdio connectors never expand host process.env");
    assert.equal(stdioCfg?.fromConfig, undefined, "custom connectors never get operator config.json trust");
    const memberApps = await call("GET /api/apps", {});
    const seenAdmin = (memberApps.payload.connected as Record<string, unknown>[]).find(item => item.name === "adminStdio");
    assert.ok(seenAdmin, "member sees that installation connector exists");
    assert.equal(seenAdmin?.env, undefined, "non-admin member never receives installation stdio env");
    assert.equal(seenAdmin?.command, undefined, "non-admin member never receives installation stdio command");
    assert.deepEqual(seenAdmin?.secretIds, [], "non-admin member never receives installation secretIds");
  } finally {
    cleanup();
  }
});

// INV-2812: the migration reaches no further than the legacy secret did. Two sandboxes' connectors shared one legacy
// secret granted to box-b alone: box-b keeps it, box-a gets nothing of it and is switched off to be connected again, and
// the shared one is removed. A credential still written in a stored address or argument goes into the Vault, and the
// record says `${KEY}` where it stood.
test("legacy connector secrets migrate without widening access, and leave no shared secret or plaintext behind", () => {
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    const base = { kind: "mcp" as const, source: "wizard-url" as const, scope: "sandbox" as const, transport: "url" as const, discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" as const };
    store.upsert({ ...base, name: "github", boxId: "box-a", url: "https://a.example.com/mcp?token=FAKEplainA&region=eu", secretIds: ["mcp_github_TOKEN"] });
    store.upsert({ ...base, name: "github", boxId: "box-b", url: "https://b.example.com/mcp", secretIds: ["mcp_github_TOKEN"] });
    const vault = new Map<string, string>([["mcp_github_TOKEN", "FAKEboxBtoken"]]);
    const grants = new Map<string, { holder: string }[]>([["mcp_github_TOKEN", [{ holder: "box:box-b" }]]]);
    store.migrateLegacySecretIds({
      heldValues: () => vault, list: () => [...grants].map(([id, g]) => ({ id, grants: g })),
      setSecret: ({ id, value, grants: g }) => { vault.set(id, value); grants.set(id, g); }, removeSecret: id => { vault.delete(id); grants.delete(id); },
    });
    const [a, b] = ["box-a", "box-b"].map(box => store.listAll().find(item => item.boxId === box)!);
    for (const id of a!.secretIds) assert.notEqual(vault.get(id), "FAKEboxBtoken", "box-a holds nothing of box-b's token");
    assert.ok([...grants.entries()].every(([id, g]) => vault.get(id) !== "FAKEboxBtoken" || g.every(grant => grant.holder === "box:box-b")), "box-b's token is granted to box-b only");
    assert.deepEqual([a!.enabled, a!.status], [false, "error"]);
    assert.equal(vault.get(b!.secretIds[0]!), "FAKEboxBtoken");
    assert.equal(vault.has("mcp_github_TOKEN"), false, "the shared legacy secret is gone");
    assert.match(a!.url!, /\?token=\$\{[A-Z0-9_]+\}&region=eu$/);
    const onDisk = readFileSync(join(dir, "custom-connectors.json"), "utf8");
    assert.equal(onDisk.includes("FAKEplainA"), false, "no plaintext left on disk");
    assert.equal(vault.get(a!.secretRefs![Object.keys(a!.secretRefs!)[0]!]!), "FAKEplainA", "it went into the Vault, named from the record");
  } finally { cleanup(); }
});

// INV-2812: each credential goes back where it was given, in the probe and in the live connection alike; a header given
// as an argument, a key in a header and a short flag are cleaned; a flag that only contains "key" is not.
test("credentials keep their place, and the common ways of writing one are cleaned without catching ordinary flags", () => {
  const url = sanitizeUrlSecrets("https://alice:FAKEpw@x.example.com/mcp/ghp_FAKEpath0000000000000000?api_key=FAKEqk#token=FAKEfrag", "svc");
  assert.equal(url.sanitizedUrl, "https://${SVC_URL_USER}:${SVC_URL_PASSWORD}@x.example.com/mcp/${SVC_PATH_2}?api_key=${SVC_QUERY_API_KEY}#token=${SVC_FRAGMENT_TOKEN}");
  const refs = Object.fromEntries(url.extracted.map(({ key }) => [key, `id_${key}`]));
  const held = new Map(url.extracted.map(({ key, value }) => [`id_${key}`, value]));
  const placed = placeCredentials(url.sanitizedUrl, { "X-API-Key": "${SVC_QUERY_API_KEY}" }, refs, held);
  assert.equal(placed.url, "https://alice:FAKEpw@x.example.com/mcp/ghp_FAKEpath0000000000000000?api_key=FAKEqk#token=FAKEfrag", "back where each was");
  assert.deepEqual(placed.headers, { "X-API-Key": "FAKEqk" });
  const record = { id: "c1", name: "svc", kind: "mcp" as const, source: "wizard-url" as const, scope: "installation" as const, transport: "url" as const, url: url.sanitizedUrl,
    headers: {}, secretRefs: refs, secretIds: Object.values(refs), discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" as const, createdAt: "", updatedAt: "" };
  const [config] = customConnectorsToMcpConfigs([record], { heldValues: () => held });
  assert.equal(config!.url, placed.url);
  assert.equal(config!.headers, undefined, "nothing was given as a header, so nothing is sent as one: never the user name as Bearer");

  const args = sanitizeArgsSecrets(["--header", "Authorization: Bearer FAKEhdr123", "X-API-Key: FAKExak", "--keyboard-layout", "us", "--api-key", "FAKEak"], "svc");
  assert.deepEqual(args.sanitizedArgs.slice(0, 5), ["--header", "Authorization: Bearer ${SVC_ARG_AUTHORIZATION_1}", "X-API-Key: ${SVC_ARG_X_API_KEY_2}", "--keyboard-layout", "us"]);
  assert.deepEqual(args.extracted.map(({ value }) => value), ["FAKEhdr123", "FAKExak", "FAKEak"]);
});

// INV-2812: what a copy may have is what the legacy grant had, no more and no longer: its expiry is kept, an expired
// grant gives nothing, and a grant to everyone becomes a grant to the record's own box.
test("migration keeps each grant's expiry, gives nothing for an expired one, and narrows a grant to everyone", () => {
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    const base = { kind: "mcp" as const, source: "wizard-url" as const, scope: "sandbox" as const, transport: "url" as const, url: "https://x.example.com/mcp", discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" as const };
    store.upsert({ ...base, name: "dated", boxId: "box-a", secretIds: ["mcp_dated_TOKEN"] });
    store.upsert({ ...base, name: "lapsed", boxId: "box-a", secretIds: ["mcp_lapsed_TOKEN"] });
    store.upsert({ ...base, name: "open", boxId: "box-a", secretIds: ["mcp_open_TOKEN"] });
    const vault = new Map([["mcp_dated_TOKEN", "FAKEdated"], ["mcp_lapsed_TOKEN", "FAKElapsed"], ["mcp_open_TOKEN", "FAKEopen"]]);
    const grants = new Map<string, { holder: string; expiresAt?: string }[]>([
      ["mcp_dated_TOKEN", [{ holder: "box:box-a", expiresAt: "2027-01-31T00:00:00.000Z" }]],
      ["mcp_lapsed_TOKEN", [{ holder: "box:box-a", expiresAt: "2026-12-01T00:00:00.000Z" }]],
      ["mcp_open_TOKEN", [{ holder: "*" }]],
    ]);
    store.migrateLegacySecretIds({
      heldValues: () => vault, list: () => [...grants].map(([id, g]) => ({ id, grants: g })),
      setSecret: ({ id, value, grants: g }) => { vault.set(id, value); grants.set(id, g); }, removeSecret: id => { vault.delete(id); grants.delete(id); },
    }, new Date("2026-12-19T00:00:00.000Z"));
    const named = (name: string) => store.listAll().find(item => item.name === name)!;
    assert.deepEqual(grants.get(named("dated").secretIds[0]!), [{ holder: "box:box-a", expiresAt: "2027-01-31T00:00:00.000Z" }]);
    assert.deepEqual([named("lapsed").secretIds, named("lapsed").enabled], [[], false], "an expired grant gives nothing");
    assert.deepEqual(grants.get(named("open").secretIds[0]!), [{ holder: "box:box-a" }], "everyone's grant is the record's box's");
  } finally { cleanup(); }
});

// INV-2812: nothing old is removed before the new records are on disk. A migration that fails, in writing the records or
// a secret, leaves the legacy secret and the old records as they were, and the next start migrates.
for (const failing of ["the records", "a secret"] as const) test(`a migration that fails writing ${failing} removes nothing, and the next one completes`, () => {
  const { dir, cleanup } = makeTempHome();
  try {
    new CustomConnectorStore(dir).upsert({ name: "gh", kind: "mcp", source: "wizard-url", scope: "installation", transport: "url", url: "https://x.example.com/mcp", secretIds: ["mcp_gh_TOKEN"], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" });
    let fail = true;
    class FailingStore extends CustomConnectorStore {
      protected override save(): void { if (fail && failing === "the records") throw new Error("disk full"); super.save(); }
    }
    const vault = new Map([["mcp_gh_TOKEN", "FAKEgh"]]);
    const deps = {
      heldValues: () => vault, list: () => [{ id: "mcp_gh_TOKEN", grants: [{ holder: "*" }] }],
      setSecret: ({ id, value }: { id: string; value: string }) => { if (fail && failing === "a secret") throw new Error("vault locked"); vault.set(id, value); },
      removeSecret: (id: string) => { vault.delete(id); },
    };
    const store = new FailingStore(dir);
    assert.equal(store.migrateLegacySecretIds(deps), 0);
    assert.equal(vault.get("mcp_gh_TOKEN"), "FAKEgh", "the legacy secret is still there");
    assert.deepEqual(store.listAll()[0]!.secretIds, ["mcp_gh_TOKEN"], "and so is the record that names it");
    assert.deepEqual(new CustomConnectorStore(dir).listAll()[0]!.secretIds, ["mcp_gh_TOKEN"], "on disk too");
    fail = false;
    assert.equal(store.migrateLegacySecretIds(deps), 1, "the next start migrates");
    assert.equal(vault.has("mcp_gh_TOKEN"), false);
    assert.match(new CustomConnectorStore(dir).listAll()[0]!.secretIds[0]!, /^mcp_org_gh_GH_TOKEN_[0-9a-f]{12}$/);
  } finally { cleanup(); }
});

// INV-2812: an address comes back byte for byte, escapes and reserved characters included; one connector's secret is one
// id, different in another box; and a record saved before credentials kept their place still sends its first as Bearer.
test("addresses round-trip exactly, secret ids are one per connector and key, and older records keep connecting", () => {
  const original = "https://us%40er:p%3Ass%2Fw@h.example.com/mcp/ghp_FAKEpath0000000000000000?api_key=a%2Bb%26c%3Dd&x=1&token=t+u#token=t%23z";
  const { sanitizedUrl, extracted } = sanitizeUrlSecrets(original, "svc");
  assert.equal(sanitizedUrl.includes("a%2Bb"), false);
  const refs = Object.fromEntries(extracted.map(({ key }) => [key, key])), held = new Map(extracted.map(({ key, value }) => [key, value]));
  assert.equal(placeCredentials(sanitizedUrl, undefined, refs, held).url, new URL(original).href);

  assert.notEqual(buildScopedConnectorSecretId("sandbox", "box-a", "gh", "TOKEN"), buildScopedConnectorSecretId("sandbox", "box-b", "gh", "TOKEN"));
  assert.equal(buildScopedConnectorSecretId("sandbox", "box-a", "gh", "TOKEN"), buildScopedConnectorSecretId("sandbox", "box-a", "gh", "TOKEN"));

  const older = { id: "c1", name: "old", kind: "mcp" as const, source: "wizard-url" as const, scope: "installation" as const, transport: "url" as const, url: "https://x.example.com/mcp",
    secretIds: ["s1"], discoveredTools: [], enabled: true, backgroundSync: false, status: "connected" as const, createdAt: "", updatedAt: "" };
  const [config] = customConnectorsToMcpConfigs([older], { heldValues: () => new Map([["s1", "FAKEold"]]) });
  assert.deepEqual(config!.headers, { Authorization: "Bearer FAKEold" });
});

// INV-2812: two parameters of one name with different values are two credentials. Saved through the route, read back from
// disk by a new store (a restart), and connected, the address is the one that was given, each value where it stood. The
// probe sees the same address the connection will.
for (const name of ["Twice", "weekly-reporting-finance-team-west-region-ops-and-planning-tools"]) test(`a connector whose address repeats a parameter keeps each value, through save, restart and connection: ${name.length} characters`, async () => {
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    const vault = new Map<string, string>();
    let probed = "";
    const deps: AppConnectorRouteDeps = {
      store, vault: { setSecret: ({ id, value }) => { vault.set(id, value); }, removeSecret: id => vault.delete(id), heldValues: () => vault },
      oauthProviders: () => [], oauthConnected: () => [], mcpStatuses: () => [],
      probe: async (entry, secrets) => { probed = placeCredentials(entry.url!, entry.headers, Object.fromEntries(Object.keys(secrets ?? {}).map(key => [key, key])), new Map(Object.entries(secrets ?? {}))).url; return { ok: true, tools: [{ name: "read" }], overBudget: false, budget: 30 }; },
    };
    const original = "https://x.example.com/mcp?api_key=FAKEfirst111&api_key=FAKEsecond22&region=eu";
    let status = 0;
    await appConnectorRoute(deps, {
      route: "POST /api/apps/mcp/save", locale: "en", role: "admin", personId: "u-admin", isOrganisation: true, visibleBoxIds: [],
      body: async () => ({ mode: "url", name, url: original, allowedTools: ["read"], scope: "installation", riskAcknowledged: true }),
      send: s => { status = s; },
    });
    assert.equal(status, 200);
    assert.equal(probed, new URL(original).href, "probed with the address as given");
    const record = new CustomConnectorStore(dir).listAll().find(item => item.name === name)!;
    assert.equal(readFileSync(join(dir, "custom-connectors.json"), "utf8").includes("FAKEfirst111"), false, "no value on disk");
    assert.notEqual(record.secretRefs![Object.keys(record.secretRefs!)[0]!], record.secretRefs![Object.keys(record.secretRefs!)[1]!], "two credentials, two secrets");
    assert.ok(Object.values(record.secretRefs!).every(id => id.length <= 96), "each id fits");
    assert.equal(new Set(record.secretIds).size, 2, "two ids as persisted, however long the name");
    const [config] = customConnectorsToMcpConfigs([record], { heldValues: () => vault });
    assert.deepEqual(config!.allowedTools, ["read"], "only reviewed tools survive restart");
    assert.equal(config!.url, new URL(original).href, "each value back where it stood, in order");
  } finally { cleanup(); }
});

// INV-2812: an id is decided by the exact scope, box, name and key, never by how they print: a long name that cuts the
// readable part, or words that split differently, do not make two secrets one.
test("a connector secret id is one per scope, box, name and key, and fits", () => {
  const long = "weekly-reporting-finance-team-west-region-ops-and-planning-tools";
  const ids = [
    buildScopedConnectorSecretId("sandbox", "box-a", long, "QUERY_API_KEY"), buildScopedConnectorSecretId("sandbox", "box-a", long, "QUERY_API_KEY_2"),
    buildScopedConnectorSecretId("installation", undefined, "a_b", "c"), buildScopedConnectorSecretId("installation", undefined, "a", "b_c"),
    buildScopedConnectorSecretId("sandbox", "box-a", "gh", "TOKEN"), buildScopedConnectorSecretId("sandbox", "box-b", "gh", "TOKEN"),
  ];
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(id => id.length <= 96 && id.startsWith("mcp_")));
  assert.equal(buildScopedConnectorSecretId("sandbox", "box-a", "gh", "TOKEN"), ids[4], "the same one twice is one id");
});
