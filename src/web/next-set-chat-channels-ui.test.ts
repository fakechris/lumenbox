/**
 * The chat-channel cards in Settings (INV-2856): the chip says the door's connection as the door
 * reports it, not that the door was once started, and it follows the door while the page is open.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { MESSAGES } from "../i18n/messages.ts";
import { NEXT_SET_CHAT_CHANNELS_JS } from "./next-set-chat-channels-ui.ts";

interface Fake { tag: string; cls: string; text: string; kids: Fake[]; dataset: Record<string, string>; appendChild(child: Fake): void; addEventListener(): void; setAttribute(): void }
const node = (tag: string, cls = "", text = ""): Fake => ({
  tag, cls, text, kids: [], dataset: {},
  appendChild(child) { this.kids.push(child); }, addEventListener() {}, setAttribute() {},
});
const all = (root: Fake): Fake[] => [root, ...root.kids.flatMap(all)];
const settle = () => new Promise(resolve => setImmediate(resolve));

type Channel = { id: string; type: string; name: string; running: boolean; credentialsSet: boolean; connection?: string };

/** The channels pane over a summary route that answers with `served.channels`, and a clock the test turns by hand. */
function page(organisation: boolean, first: Channel[]) {
  const served = { channels: first, asked: 0 };
  const timers: (() => void)[] = [];
  let view = node("main");
  let drawn = 0;
  const context = vm.createContext({
    next: { view: "settings", agents: {} }, settings: { pane: "doors", me: {} },
    el: node, t: (key: string) => key, isOrganisation: () => organisation, canOperateInstallation: () => true,
    selectOf: () => node("select"), labelled: (_label: string, input: Fake) => input, toast() {}, failed() {}, postJson: () => Promise.resolve({}),
    getJson: () => { served.asked += 1; return Promise.resolve({ channels: served.channels, isOrganisation: organisation }); },
    setTimeout: (run: () => void) => timers.push(run), clearTimeout() {},
    render: () => { drawn += 1; view = node("main"); vm.runInContext("renderChatChannelsWorkspace(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_SET_CHAT_CHANNELS_JS, context);
  vm.runInContext('doorsTab = "chat"; render();', context);
  return {
    served, context,
    drawn: () => drawn,
    /** Each card's name and what its chip says. */
    chips: () => Object.fromEntries(all(view).filter(n => n.cls === "chat-card").map(card => [all(card).find(n => n.cls === "chat-card-name")!.text, all(card).find(n => n.cls === "chip")!.text])),
    /** Lets every pending timer fire once, then the request it made answer. */
    async tick() { for (const run of timers.splice(0)) run(); await settle(); },
  };
}

const ding = (patch: Partial<Channel>): Channel => ({ id: "dingtalk", type: "dingtalk", name: "dingtalk", running: true, credentialsSet: true, ...patch });

test("the chip says connected, reconnecting or stopped as the door reports it, never connected over a lost connection (INV-2856)", async () => {
  const personal = page(false, [ding({ connection: "reconnecting" }), { id: "feishu", type: "feishu", name: "feishu", running: true, credentialsSet: true, connection: "connected" }]);
  await settle();
  assert.deepEqual(personal.chips(), {
    "ui.next.chatChannels.brand.feishu": "ui.next.apps.status.connected",
    "ui.next.chatChannels.brand.dingtalk": "ui.next.chatChannels.reconnecting",
  }, "a started door whose stream is being retried is not shown as connected");

  personal.served.channels = [ding({ running: false, connection: "stopped" })];
  await personal.tick();
  assert.deepEqual(personal.chips(), {
    "ui.next.chatChannels.brand.feishu": "ui.next.chatChannels.noPublicUrl",
    "ui.next.chatChannels.brand.dingtalk": "ui.next.chatChannels.configuredStopped",
  }, "a stopped door with its credentials saved, and one never set up, read as they did");

  const organisation = page(true, [
    ding({ name: "Corp DingTalk", connection: "reconnecting" }),
    { id: "feishu", type: "feishu", name: "Corp Feishu", running: true, credentialsSet: true, connection: "connected" },
    { id: "telegram", type: "telegram", name: "Corp Telegram", running: false, credentialsSet: true, connection: "stopped" },
  ]);
  await settle();
  assert.deepEqual(organisation.chips(), {
    "Corp DingTalk": "ui.next.chatChannels.reconnecting",
    "Corp Feishu": "ui.next.chatChannels.orgReady",
    "Corp Telegram": "ui.next.doors.off",
  });
});

test("a door that reports no connection keeps the chip its running flag gave it (INV-2856)", async () => {
  const personal = page(false, [ding({}), { id: "feishu", type: "feishu", name: "feishu", running: false, credentialsSet: true }]);
  await settle();
  assert.deepEqual(personal.chips(), {
    "ui.next.chatChannels.brand.feishu": "ui.next.chatChannels.configuredStopped",
    "ui.next.chatChannels.brand.dingtalk": "ui.next.apps.status.connected",
  });
});

test("the chip follows the door while the page is open: lost shows reconnecting, restored shows connected again (INV-2856)", async () => {
  const shown = page(false, [ding({ connection: "connected" })]);
  await settle();
  assert.equal(shown.chips()["ui.next.chatChannels.brand.dingtalk"], "ui.next.apps.status.connected");

  shown.served.channels = [ding({ connection: "reconnecting" })];
  await shown.tick();
  assert.equal(shown.chips()["ui.next.chatChannels.brand.dingtalk"], "ui.next.chatChannels.reconnecting");

  shown.served.channels = [ding({ connection: "connected" })];
  await shown.tick();
  assert.equal(shown.chips()["ui.next.chatChannels.brand.dingtalk"], "ui.next.apps.status.connected");

  // Nothing changed: the page is asked again but not redrawn, so a half-made choice on it is not wiped.
  const before = shown.drawn(), asked = shown.served.asked;
  await shown.tick();
  assert.equal(shown.served.asked, asked + 1);
  assert.equal(shown.drawn(), before);

  // A wizard being filled in is not redrawn under the person; the change shows once it is closed.
  vm.runInContext('chatChanUi.wizardType = "dingtalk"', shown.context);
  shown.served.channels = [ding({ connection: "reconnecting" })];
  await shown.tick();
  assert.equal(shown.drawn(), before, "no redraw while the wizard is open");
  vm.runInContext('chatChanUi.wizardType = ""; render();', shown.context);
  assert.equal(shown.chips()["ui.next.chatChannels.brand.dingtalk"], "ui.next.chatChannels.reconnecting");

  // Away from the pane nothing is asked.
  vm.runInContext('settings.pane = "model"', shown.context);
  const away = shown.served.asked;
  await shown.tick();
  await shown.tick();
  assert.equal(shown.served.asked, away);
});

test("reconnecting is worded in both languages (INV-2856)", () => {
  assert.equal(MESSAGES.zh["ui.next.chatChannels.reconnecting"], "正在重连");
  assert.equal(MESSAGES.en["ui.next.chatChannels.reconnecting"], "Reconnecting");
});
