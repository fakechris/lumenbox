import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CustomConnectorStore,
  customConnectorsToMcpConfigs,
  parseMcpServersJson,
  probeMcpEntry,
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

test("probeMcpEntry handshakes remote MCP and flags tool budget overflow (INV-2777)", async () => {
  let step = 0;
  const fakeFetch = (async () => {
    step++;
    if (step === 1) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05" } }), {
        status: 200,
        headers: { "mcp-session-id": "sess-1" },
      });
    }
    const tools = Array.from({ length: 32 }, (_, i) => ({ name: `tool_${i}`, description: `Tool ${i}` }));
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools } }), { status: 200 });
  }) as unknown as typeof fetch;

  const result = await probeMcpEntry(
    { name: "big", transport: "url", url: "https://mcp.example.com/mcp", extractedSecrets: [] },
    "tok",
    fakeFetch,
    async () => ["93.184.216.34"],
  );
  assert.equal(result.ok, true);
  assert.equal(result.tools.length, 32);
  assert.equal(result.overBudget, true);
  assert.equal(result.budget, 30);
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
        principalId: "u-alice",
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

    // Conversational AskSecret auto-registers Custom connector, visible in GET /api/apps, and Disconnect revokes Vault secret
    vaultData.set("POD_API_KEY", "pod-live-token");
    const custom = store.registerFromAskSecret({
      secretId: "POD_API_KEY",
      description: "Token for https://pod.lumenopen.com",
      agentId: "ada",
      boxId: "box-alice",
      ownerPrincipalId: "u-alice",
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

test("INV-2789: probeMcpEntry blocks loopback, metadata, private IPs, DNS rebinding, redirects to loopback, and never echoes remote body", async () => {
  let fetchCalled = 0;
  const neverFetch = (async () => {
    fetchCalled++;
    return new Response("internal secret body", { status: 200 });
  }) as unknown as typeof fetch;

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
    const res = await probeMcpEntry({ name: "bad", transport: "url", url, extractedSecrets: [] }, undefined, neverFetch);
    assert.equal(res.ok, false, `expected ${url} to be blocked`);
    assert.match(res.error ?? "", /egress policy/i);
  }
  assert.equal(fetchCalled, 0, "blocked targets must never trigger fetch");

  // DNS resolving to private/loopback IP is blocked before fetch
  const rebindRes = await probeMcpEntry(
    { name: "rebind", transport: "url", url: "https://evil.example.com/mcp", extractedSecrets: [] },
    undefined,
    neverFetch,
    async () => ["127.0.0.1"],
  );
  assert.equal(rebindRes.ok, false);
  assert.equal(fetchCalled, 0);

  // Redirect from public host to loopback is blocked on hop 2
  let hops = 0;
  const redirectFetch = (async () => {
    hops++;
    return new Response("", { status: 302, headers: { location: "http://127.0.0.1:9000/admin" } });
  }) as unknown as typeof fetch;
  const redirRes = await probeMcpEntry(
    { name: "redir", transport: "url", url: "https://public.example.com/mcp", extractedSecrets: [] },
    undefined,
    redirectFetch,
    async host => (host === "public.example.com" ? ["93.184.216.34"] : ["127.0.0.1"]),
  );
  assert.equal(redirRes.ok, false);
  assert.equal(hops, 1);
  assert.match(redirRes.error ?? "", /egress policy/i);

  // Remote error text is never echoed back
  const errFetch = (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, error: { message: "INTERNAL_SECRET_STACK_TRACE" } }), { status: 200 })) as unknown as typeof fetch;
  let callNum = 0;
  const errThenInit = (async (...args: Parameters<typeof fetch>) => {
    callNum++;
    if (callNum === 1) return new Response("{}", { status: 200 });
    return errFetch(...args);
  }) as unknown as typeof fetch;
  const errRes = await probeMcpEntry(
    { name: "err", transport: "url", url: "https://public.example.com/mcp", extractedSecrets: [] },
    undefined,
    errThenInit,
    async () => ["93.184.216.34"],
  );
  assert.equal(errRes.ok, false);
  assert.equal((errRes.error ?? "").includes("INTERNAL_SECRET_STACK_TRACE"), false);

  // Route enforces allowMemberCustomMcp and personalBoxId on POST /api/apps/mcp/test
  const { dir, cleanup } = makeTempHome();
  try {
    const store = new CustomConnectorStore(dir);
    store.setAllowMemberCustomMcp(false);
    let status = 0;
    await appConnectorRoute(
      { store, vault: {}, oauthProviders: () => [], oauthConnected: () => [], mcpStatuses: () => [], probe: async () => ({ ok: true, tools: [], overBudget: false, budget: 30 }) },
      {
        route: "POST /api/apps/mcp/test",
        locale: "en",
        role: "driver",
        principalId: "u-alice",
        isOrganisation: true,
        personalBoxId: "box-alice",
        visibleBoxIds: ["box-alice"],
        body: async () => ({ mode: "url", name: "x", url: "https://public.example.com/mcp" }),
        send: s => { status = s; },
      },
    );
    assert.equal(status, 403);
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
      const principalId = overrides.principalId ?? "u-alice";
      const handled = await appConnectorRoute(deps, {
        route,
        locale: "en",
        role,
        principalId,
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
    const rmOwn = await call("POST /api/apps/remove", { id: ownItem.id });
    assert.equal(rmOwn.status, 200);
    assert.equal(vaultMap.has("ALICE_OWN_KEY"), true, "pre-existing secret referenced via /api/apps/custom must not be deleted");

    // 4. Same-name connector across installation (admin) and sandbox (driver) never collide or overwrite
    const adminGithub = await call("POST /api/apps/mcp/save", {
      mode: "url", name: "github", url: "https://mcp.github.com/sse", authMode: "bearer", token: "admin-token-A",
    }, { role: "admin", principalId: "u-admin" });
    assert.equal(adminGithub.status, 200);
    const adminItem = (adminGithub.payload.items as { id: string; secretIds: string[] }[])[0]!;
    const adminSecretId = adminItem.secretIds[0]!;

    const aliceGithub = await call("POST /api/apps/mcp/save", {
      mode: "url", name: "github", url: "https://mcp.github.com/sse", authMode: "bearer", token: "alice-token-B", riskAcknowledged: true,
    });
    assert.equal(aliceGithub.status, 200);
    const aliceItem = (aliceGithub.payload.items as { id: string; secretIds: string[] }[])[0]!;
    const aliceSecretId = aliceItem.secretIds[0]!;
    assert.notEqual(adminSecretId, aliceSecretId);
    assert.equal(vaultMap.get(adminSecretId)?.value, "admin-token-A");
    assert.deepEqual(vaultMap.get(adminSecretId)?.grants, [{ holder: "*" }]);
    assert.equal(vaultMap.get(aliceSecretId)?.value, "alice-token-B");

    // Removing Alice's github connector removes ONLY Alice's secret, never Admin's
    const rmAlice = await call("POST /api/apps/remove", { id: aliceItem.id });
    assert.equal(rmAlice.status, 200);
    assert.equal(vaultMap.has(aliceSecretId), false);
    assert.equal(vaultMap.get(adminSecretId)?.value, "admin-token-A");

    // 5. URL userinfo/query secrets and stdio args secrets are stripped into Vault, never stored or returned plaintext
    const urlSecretSave = await call("POST /api/apps/mcp/save", {
      mode: "url",
      name: "SecretUrlMcp",
      url: "https://alice:topsecretpw@mcp.example.com/sse?api_key=sk-url-secret-12345678&mode=fast",
      riskAcknowledged: true,
    });
    assert.equal(urlSecretSave.status, 200);
    const jsonArgsSave = await call("POST /api/apps/mcp/save", {
      mode: "json",
      json: JSON.stringify({
        mcpServers: {
          cliTool: {
            command: "$LUMENBOX_TOOLS/bin/cli-mcp",
            args: ["--api-key", "sk-arg-secret-98765432", "--token=ghp_1234567890abcdef"],
          },
        },
      }),
      riskAcknowledged: true,
    });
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
        setSecret: ({ id, value }) => { legacyVault.set(id, value); },
      });
      assert.equal(count, 1);
      const migrated = legacyStore.listAll()[0]!;
      assert.match(migrated.secretIds[0]!, /^mcp_org_/);
      assert.equal(legacyVault.get(migrated.secretIds[0]!), "legacy-val-1");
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
          principalId: "u-alice",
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
    assert.deepEqual(failSave.payload.items[0].discoveredTools, []);

    // 2. Working HTTP MCP saves server-verified tools and projects into McpServerConfig with Bearer header from Vault
    probeOk = true;
    const okSave = await call("POST /api/apps/mcp/save", {
      mode: "url",
      name: "LiveMcp",
      url: "https://live.example.com/mcp",
      authMode: "bearer",
      token: "live-tok-123",
      riskAcknowledged: true,
    });
    assert.equal(okSave.status, 200);
    assert.equal(okSave.payload.items[0].status, "connected");
    assert.deepEqual(okSave.payload.items[0].discoveredTools, [{ name: "server_verified_tool" }]);
    assert.ok(reloadCount >= 2);

    // 3. Member-submitted stdio command is NEVER projected to run on host
    const memberStdio = await call("POST /api/apps/mcp/save", {
      mode: "json",
      json: JSON.stringify({ mcpServers: { memberCli: { command: "$LUMENBOX_TOOLS/bin/cli", args: [] } } }),
      riskAcknowledged: true,
    });
    assert.equal(memberStdio.status, 200);
    assert.equal(memberStdio.payload.items[0].status, "paused");

    const configs = customConnectorsToMcpConfigs(store.listAll(), { heldValues: () => vaultVals });
    const liveCfg = configs.find(c => c.name === "LiveMcp");
    assert.ok(liveCfg, "LiveMcp must be projected into McpManager configs");
    assert.equal(liveCfg?.url, "https://live.example.com/mcp");
    assert.equal(liveCfg?.headers?.Authorization, "Bearer live-tok-123");
    assert.equal(configs.some(c => c.name === "memberCli"), false, "member sandbox stdio must not execute on host");
  } finally {
    cleanup();
  }
});
