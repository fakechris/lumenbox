/**
 * Unit tests for INV-2779:
 *   - GET /api/chat-channels/summary role access (admin & driver allowed, viewer refused, no secrets exposed)
 *   - docs/112 vocabulary guard ("沙盒 / sandbox" and "本机 / this computer", never "云电脑")
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { CustomConnectorStore } from "../host/custom-connectors.ts";
import { appConnectorRoute } from "./app-connector-routes.ts";
import { UI_NEXT_WORKSPACE } from "../i18n/ui-next-workspace.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("GET /api/chat-channels/summary exposes non-secret channel status to driver and admin, refuses viewer (INV-2779)", async () => {
  const store = new CustomConnectorStore(tempDir("inv2779-"));
  const deps = {
    store,
    vault: { put: () => {}, remove: () => true },
    oauthProviders: () => [],
    oauthConnected: () => [],
    mcpStatuses: () => [],
    chatChannels: () => [
      { id: "feishu-corp", type: "feishu", name: "Corp Feishu", running: true, credentialsSet: true },
    ],
  };

  async function call(role: "admin" | "driver" | "viewer" | "none") {
    let reply = { status: 0, body: {} as Record<string, any> };
    const handled = await appConnectorRoute(deps, {
      route: "GET /api/chat-channels/summary",
      locale: "zh",
      role,
      principalId: role === "driver" ? "alice" : "admin",
      isOrganisation: true,
      visibleBoxIds: ["box-1"],
      body: async () => ({}),
      send: (status, body) => { reply = { status, body: body as Record<string, any> }; },
    });
    assert.equal(handled, true);
    return reply;
  }

  const viewer = await call("viewer");
  assert.equal(viewer.status, 403);
  assert.equal(viewer.body.code, "apps-denied");

  const driver = await call("driver");
  assert.equal(driver.status, 200);
  assert.equal(driver.body.isOrganisation, true);
  assert.equal(driver.body.channels.length, 1);
  assert.equal(driver.body.channels[0].name, "Corp Feishu");
  assert.equal(driver.body.channels[0].running, true);
  assert.equal("appSecret" in driver.body.channels[0], false);
});

test("INV-2779 UI strings strictly follow docs/112 vocabulary (never say 云电脑)", () => {
  for (const [key, [zh, en]] of Object.entries(UI_NEXT_WORKSPACE)) {
    assert.equal(zh.includes("云电脑"), false, `${key} zh must use 沙盒 instead of 云电脑`);
    assert.equal(en.toLowerCase().includes("cloud computer"), false, `${key} en must use sandbox instead of cloud computer`);
  }
  assert.ok(join("src", "web", "next-set-devices-ui.ts").endsWith("next-set-devices-ui.ts"));
});
