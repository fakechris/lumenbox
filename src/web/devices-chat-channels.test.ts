/**
 * Unit tests for INV-2779 & INV-2797:
 *   - summarizeChatChannels separates configured (`credentialsSet`) from `running` and strips all secrets
 *   - GET /api/chat-channels/summary role access (admin & driver allowed, viewer refused, no secrets exposed)
 *   - Sandboxes & Devices UI uses real sandbox connection status, has no fake localStorage browser-bridge policy,
 *     and Connect Chat Tools only lists real configurable channels with honest unset default agent state
 *   - docs/112 vocabulary guard ("沙盒 / sandbox" and "本机 / this computer", never "云电脑")
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { CustomConnectorStore } from "../host/custom-connectors.ts";
import { appConnectorRoute, hasChannelCredentials, summarizeChatChannels } from "./app-connector-routes.ts";
import { NEXT_BOXES_JS } from "./next-boxes-ui.ts";
import { runInNewContext } from "node:vm";
import { NEXT_SET_DEVICES_JS } from "./next-set-devices-ui.ts";
import { NEXT_SET_CHAT_CHANNELS_JS } from "./next-set-chat-channels-ui.ts";
import { UI_NEXT_WORKSPACE } from "../i18n/ui-next-workspace.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

test("summarizeChatChannels separates credentialsSet from running and strips secret fields (INV-2797)", () => {
  const recordsWithSecrets = [
    { id: "feishu-live", type: "feishu", name: "Corp Feishu", appSecret: "sec_feishu_must_not_leak", botToken: "tok_leak" },
    { id: "dingtalk-stopped", type: "dingtalk", name: "Corp DingTalk", clientSecret: "sec_ding_must_not_leak" },
    { id: "feishu-empty", type: "feishu", name: "Unconfigured Feishu" },
  ];
  const summarized = summarizeChatChannels(
    [{ name: "feishu-live", running: true }, { name: "dingtalk-stopped", running: false }],
    recordsWithSecrets,
    r => r.id === "feishu-live" || r.id === "dingtalk-stopped",
  );
  assert.deepEqual(summarized, [
    { id: "feishu-live", type: "feishu", name: "Corp Feishu", running: true, connection: "connected", credentialsSet: true },
    { id: "dingtalk-stopped", type: "dingtalk", name: "Corp DingTalk", running: false, connection: "stopped", credentialsSet: true },
    { id: "feishu-empty", type: "feishu", name: "Unconfigured Feishu", running: false, connection: "stopped", credentialsSet: false },
  ]);
  // A started door's own account of its connection goes to the page as it is (INV-2856).
  const retried = summarizeChatChannels([{ name: "dingtalk-stopped", running: true, connection: "reconnecting" }], recordsWithSecrets, () => true);
  assert.deepEqual(retried.map(c => c.connection), ["stopped", "reconnecting", "stopped"]);
  const serialized = JSON.stringify(summarized);
  assert.equal(serialized.includes("sec_feishu_must_not_leak"), false);
  assert.equal(serialized.includes("sec_ding_must_not_leak"), false);
  assert.equal(serialized.includes("tok_leak"), false);
});

test("a door's credentials are set exactly when the door could start: one answer for sign-in, the first screen and the channels page (INV-2822)", () => {
  const set = (id: string, type: string, env: Record<string, string>) => hasChannelCredentials({ id, type }, id.toUpperCase().replace(/[^A-Z0-9]+/g, "_"), {}, env);
  // Telegram starts from TELEGRAM_BOT_TOKEN only; a token under the door's own name starts nothing.
  assert.equal(set("telegram", "telegram", { TELEGRAM_BOT_TOKEN: "t" }), true);
  assert.equal(set("telegram-2", "telegram", { TELEGRAM_2_BOT_TOKEN: "t" }), false);
  // A tailmsg door needs no credentials to start.
  assert.equal(set("tailmsg", "tailmsg", {}), true);
  // Feishu and DingTalk by the record id, both halves, saved in the config or in the environment; blank is not set.
  assert.equal(set("feishu-work", "feishu", { FEISHU_WORK_APP_ID: "a", FEISHU_WORK_APP_SECRET: "b" }), true);
  assert.equal(set("feishu-work", "feishu", { FEISHU_WORK_APP_ID: "a", FEISHU_WORK_APP_SECRET: " " }), false);
  assert.equal(hasChannelCredentials({ id: "dingtalk", type: "dingtalk" }, "DINGTALK", { DINGTALK_CLIENT_ID: "a" }, { DINGTALK_CLIENT_SECRET: "b" }), true);
});

test("GET /api/chat-channels/summary exposes non-secret channel status to driver and admin, refuses viewer (INV-2779, INV-2797)", async () => {
  const store = new CustomConnectorStore(tempDir("inv2779-"));
  const rawRecords = [
    { id: "feishu-corp", type: "feishu", name: "Corp Feishu", appSecret: "super-secret-value" },
    { id: "ding-paused", type: "dingtalk", name: "feishu-corp", clientSecret: "another-secret" },
  ];
  const deps = {
    store,
    vault: { put: () => {}, remove: () => true },
    oauthProviders: () => [],
    oauthConnected: () => [],
    mcpStatuses: () => [],
    chatChannels: (includeDetail: boolean) => summarizeChatChannels(
      [{ name: "feishu-corp", running: true, detail: "socket ready" }, { name: "ding-paused", running: false, detail: "not configured to start" }],
      rawRecords,
      () => true,
      includeDetail,
    ),
  };

  async function call(role: "admin" | "driver" | "viewer" | "none") {
    let reply = { status: 0, body: {} as Record<string, any> };
    const handled = await appConnectorRoute(deps, {
      route: "GET /api/chat-channels/summary",
      locale: "zh",
      role,
      personId: role === "driver" ? "alice" : "admin",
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
  assert.equal(driver.body.channels.length, 2);
  assert.equal(driver.body.channels[0].running, true);
  assert.equal(driver.body.channels[0].credentialsSet, true);
  assert.equal(driver.body.channels[1].running, false);
  assert.equal(driver.body.channels[1].credentialsSet, true);
  assert.ok(driver.body.channels.every((channel: object) => !("detail" in channel)), "runtime detail stays admin-only");
  assert.equal(JSON.stringify(driver.body).includes("super-secret-value"), false);
  assert.equal(JSON.stringify(driver.body).includes("another-secret"), false);
  const admin = await call("admin");
  assert.equal(admin.status, 200);
  assert.deepEqual(admin.body.channels.map((channel: { detail: string }) => channel.detail), ["socket ready", "not configured to start"]);
  assert.doesNotMatch(JSON.stringify(admin.body), /super-secret-value|another-secret/);
});

test("INV-2797 UI truthfulness: no fake localStorage browser-bridge policy, real sandbox state, no nonexistent channels", () => {
  assert.equal(NEXT_SET_DEVICES_JS.includes("lumenbox.browserBridgePolicy"), false, "must not persist fake browser-bridge policy to localStorage");
  assert.equal(NEXT_SET_DEVICES_JS.includes("browserPolicySaved"), false, "must not toast saved for an unimplemented browser-bridge policy");
  for (const shared of [true, false]) {
    const box = { id: "one", name: "Desk", members: "everyone", shared, connected: shared, version: "1.2.3" };
    const link = runInNewContext(NEXT_BOXES_JS + "\nboxes.list = [row]; boxNotice(); sandboxVersion(row);", {
      row: box, chat: { box: "one" }, $: () => ({ replaceChildren(node: { text: string }) {
        assert.equal(node.text, "Desk · " + (shared ? "ui.next.devices.sandboxTeam · ui.next.box.on" : "ui.next.boxset.personal · ui.next.box.off"));
      } }),
      el: (_tag: string, _cls: string, text: string) => ({ text, addEventListener() {} }),
      t: (key: string, args?: { image: string }) => args?.image ?? key,
    });
    assert.equal(link, box.version);
  }
  assert.equal(NEXT_SET_CHAT_CHANNELS_JS.includes('"wecom"'), false, "must not list unimplemented WeCom channel card");
  assert.equal(NEXT_SET_CHAT_CHANNELS_JS.includes('"wechat"'), false, "must not list unimplemented WeChat channel card");
  assert.equal(NEXT_SET_CHAT_CHANNELS_JS.includes("defaultAgentUnset"), true, "default agent picker must show unset option when none is configured");
});

test("INV-2779 UI strings strictly follow docs/112 vocabulary (never say 云电脑)", () => {
  for (const [key, [zh, en]] of Object.entries(UI_NEXT_WORKSPACE)) {
    assert.equal(zh.includes("云电脑"), false, `${key} zh must use 沙盒 instead of 云电脑`);
    assert.equal(en.toLowerCase().includes("cloud computer"), false, `${key} en must use sandbox instead of cloud computer`);
  }
});
