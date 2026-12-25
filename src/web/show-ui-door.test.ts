/**
 * A card posted in a chat, and the press that comes back from it: the ledger, the card Feishu draws, the channel
 * manager and the work check together. A chat keeps every card it was sent, so what is asked of each case is which
 * drawing the button was on.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { WorkAttention, type CurrentWork } from "../agents/work-attention.ts";
import { renderSurfaceCard, surfacePress } from "../channels/feishu.ts";
import { ChannelManager, type ChannelAdapter, type InboundMessage } from "../channels/manager.ts";
import type { SurfaceCardState } from "../channels/surface-card.ts";
import { surfaceActionWork } from "../host/surface-action.ts";
import { parseActionText, SurfaceLedger } from "../host/show-ui.ts";
import { TaskStore } from "../host/tasks.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { showUiDoor } from "./show-ui-door.ts";

useTempDirCleanup();

type Button = Parameters<typeof surfacePress>[0];
const COMPONENTS = [
  { id: "root", component: "Column", children: ["what", "ok"] },
  { id: "what", component: "Text", text: { path: "/what" } },
  { id: "ok", component: "Approve", title: "Go ahead?" },
];

/** Ada, driven from one Feishu chat; every card she posts there stays, as it does in the app. */
async function chat() {
  const path = join(tempDir("show-ui-door-"), "surfaces.jsonl"), tasks = new TaskStore(null), focus = new WorkAttention(undefined, () => 0, tasks.workRoots);
  let surfaces = new SurfaceLedger(path), generation = 0;
  const posted: { buttons: Button[] }[] = [], said: string[] = [], ran: { taskId?: string; text: string }[] = [];
  let down = false, inbound: ((message: InboundMessage) => Promise<string | undefined>) | undefined;
  const adapter = {
    name: "feishu", start: async (onMessage: typeof inbound) => { inbound = onMessage; }, stop() {}, send: async (_identity: string, text: string) => { said.push(text); },
    sendToChat: async (_chat: string, text: string) => { said.push(text); },
    postSurfaceCard: async (_identity: string, card: SurfaceCardState, chatKey?: string) => {
      if (down) throw new Error("feishu delivery unconfirmed");
      // Through JSON, as the wire carries it.
      const drawn = JSON.parse(JSON.stringify(renderSurfaceCard(card, chatKey))) as { elements: { tag: string; actions?: { value: Button }[] }[] };
      posted.push({ buttons: (drawn.elements.find(element => element.tag === "action")?.actions ?? []).map(action => action.value) });
    },
  } as unknown as ChannelAdapter;
  const manager = new ChannelManager({
    mayDrive: () => true, log() {},
    interactionTask: message => {
      const parsed = parseActionText(message.text);
      const result = surfaceActionWork({ action: parsed && { surface: parsed.surfaceId, name: parsed.name }, text: message.text, chatCard: { draw: message.cardDraw }, agentId: "ada", conversation: "main", surfaces, focus, tasks });
      return "error" in result ? { refused: result.superseded ? "superseded" : "over" } : result.taskBinding.taskId;
    },
    ask: async (_agent, text, _identity, _chat, _progress, _thread, taskId) => { ran.push({ ...(taskId !== undefined ? { taskId } : {}), text }); return "done"; },
    board: { open: () => { throw new Error("a press opened new work"); }, started() {}, closed: () => "done" },
  });
  manager.register(adapter, true, "test");
  manager.start();
  await new Promise(resolve => setImmediate(resolve));
  const door = () => showUiDoor({
    surfaces, broadcast() {}, tasks: () => tasks, progressFor: () => ({}) as never,
    toChat: input => {
      (manager as unknown as { lastAsker: Map<string, unknown> }).lastAsker.set("ada", { adapter, identity: "feishu:ou_1", chatKey: "feishu:oc_1" });
      const { conversation: _here, ...rest } = input;
      return manager.showSurface(rest);
    },
  });
  return {
    posted, ran, surfaces: () => surfaces,
    /** What the chat was told a press did not do. */
    refused: () => said.filter(line => line !== "done"),
    /** New work in this conversation: what was being done before is over. */
    work(title: string): CurrentWork {
      generation += 1;
      const state: CurrentWork = { id: `work-${generation}`, taskId: `t${generation}`, owner: "ada", conversation: "main", generation, epoch: 0, status: "waiting", messages: [`m${generation}`], peers: [], awaiting: [] };
      tasks.create({ title, requester: "web", assigneeId: "ada", conversation: "main", origin: { kind: "user" }, workRoot: { state } });
      focus.project(state);
      return state;
    },
    show: async (work: CurrentWork, call: Record<string, unknown>) => {
      const shown = await door()({ agentId: "ada", agentName: "Ada", conversation: "main", surface: "confirm", work, ...call });
      assert.ok("where" in shown, JSON.stringify(shown));
      return shown.where;
    },
    /** Whether Feishu takes what is posted. */
    offline(is: boolean) { down = is; },
    /** The first button of a card in the chat, by its place there. */
    press: async (card: number) => {
      const press = surfacePress(posted[card]!.buttons[0])!;
      assert.ok(press, "the button speaks an action");
      await inbound!({ identity: "feishu:ou_1", chatKey: "feishu:oc_1", senderLabel: "Song", messageId: `om_${card}`, interaction: true, addressed: true, ...press });
      await manager.idle();
    },
    restart() { surfaces = new SurfaceLedger(path); },
    stop: () => manager.stop(),
  };
}

test("a button on an earlier card does nothing once the card's id is used for later work, and the chat is told; the current card's button works", async () => {
  const c = await chat();
  const first = c.work("Delete the old exports");
  await c.show(first, { components: COMPONENTS, data: { what: "Delete 3 old exports" } });
  await c.press(0);
  assert.deepEqual(c.ran.map(turn => turn.taskId), ["t1"], "the card in front of the person works");

  const second = c.work("Delete the customer archive");
  await c.show(second, { components: COMPONENTS, data: { what: "Delete the customer archive" } });
  await c.press(0);
  assert.deepEqual(c.ran.map(turn => turn.taskId), ["t1"], "the old card approved the later work");
  assert.deepEqual(c.refused(), ["superseded"], "a press that did nothing says so where it was made");

  await c.press(1);
  assert.deepEqual(c.ran.map(turn => turn.taskId), ["t1", "t2"]);
  // Kept over a restart: the ledger holds which drawing is current.
  c.restart();
  await c.press(0);
  await c.press(1);
  assert.deepEqual(c.ran.map(turn => turn.taskId), ["t1", "t2", "t2"]);
  assert.equal(c.refused().length, 2);
  c.stop();
});

test("a card updated for the same work is posted again, and only the newest one speaks: the older says what it no longer asks", async () => {
  const c = await chat(), work = c.work("Buy the tickets");
  await c.show(work, { components: COMPONENTS, data: { what: "Buy for 100" } });
  await c.show(work, { patch: [{ path: "/what", value: "Buy for 200" }] });
  await c.press(0);
  assert.deepEqual([c.ran.length, c.refused()], [0, ["superseded"]], "yes to 100 is not yes to 200");
  await c.press(1);
  assert.deepEqual(c.ran.map(turn => turn.taskId), ["t1"]);
  c.stop();
});

test("a card whose work is over refuses out loud, and a card closed by the agent does too", async () => {
  const c = await chat(), work = c.work("Pick a venue");
  await c.show(work, { components: COMPONENTS, data: { what: "The Harbor Room" } });
  c.work("Something else"); // the card was not drawn again, but its work is no longer what is being done
  await c.press(0);
  assert.deepEqual([c.ran.length, c.refused()], [0, ["over"]]);
  await c.show(work, { close: true });
  await c.press(0);
  assert.deepEqual([c.ran.length, c.refused()], [0, ["over", "over"]]);
  c.stop();
});

test("a card posted before drawings had names keeps working until it is drawn again", async () => {
  const c = await chat(), work = c.work("Renew the domain");
  await c.show(work, { components: COMPONENTS, data: { what: "Renew" } });
  // As the version before this one left them: no name in the record, none on the button.
  const { draw: _name, ...before } = c.surfaces().get("ada", "main", "confirm")!;
  c.surfaces().record(before);
  for (const button of c.posted[0]!.buttons) delete button!.draw;
  await c.press(0);
  assert.deepEqual([c.ran.length, c.refused()], [1, []]);
  await c.show(work, { data: { what: "Renew for two years" } });
  await c.press(0);
  assert.deepEqual([c.ran.length, c.refused()], [1, ["superseded"]]);
  await c.press(1);
  assert.equal(c.ran.length, 2);
  c.stop();
});

test("an update the chat did not get is told to the agent, as the card before it no longer acts; shown again, it does", async () => {
  const c = await chat(), work = c.work("Buy the tickets");
  assert.equal(await c.show(work, { components: COMPONENTS, data: { what: "Buy for 100" } }), "feishu:ou_1");
  c.offline(true);
  assert.match(await c.show(work, { data: { what: "Buy for 200" } }), /in the app \(their chat did not get it.*call ShowUI again/);
  await c.press(0);
  assert.deepEqual([c.ran.length, c.refused()], [0, ["superseded"]]);
  c.offline(false);
  assert.equal(await c.show(work, { data: { what: "Buy for 200" } }), "feishu:ou_1");
  await c.press(1);
  assert.equal(c.ran.length, 1);
  c.stop();
});
