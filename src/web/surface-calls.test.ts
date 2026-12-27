/**
 * A card over reads and reloads: the host's own ShowUI door, the record it leaves, what the page is sent of it and the
 * page's own functions, with the processor and catalog the page draws with. What is asked each time is what the person
 * sees: the agent's latest data, and what they entered themselves.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core/v0_9";
import { proveSurface, showUiCatalog, SurfaceLedger } from "../host/show-ui.ts";
import type { A2uiMessage } from "../host/show-ui-catalog.ts";
import type { SurfaceEvent } from "./page-protocol.ts";
import { threadAnswer } from "./request-thread.ts";
import { showUiDoor } from "./show-ui-door.ts";
import { messagesOf } from "./client-api/conversations.ts";
import { SURFACE_CALLS_KEPT } from "./surface-calls.ts";
import { fakeEl, type Fake, pageFunctions } from "./testing/first-screen-page.ts";
import { type DisplayEntry, toDisplayEntries } from "./transcript.ts";

const FORM = [
  { id: "root", component: "Column", children: ["name", "pick", "steps", "go"] },
  { id: "name", component: "TextField", label: "Name", value: { path: "/form/name" } },
  { id: "pick", component: "ChoicePicker", label: "Seat", options: [{ label: "Aisle", value: "a" }, { label: "Window", value: "w" }], value: { path: "/form/seat" } },
  { id: "steps", component: "Progress", steps: { path: "/steps" } },
  { id: "go", component: "Button", child: "goLabel", action: { event: { name: "send", context: { name: { path: "/form/name" } } } } },
  { id: "goLabel", component: "Text", text: "Send" },
];
const DATA = { form: { name: "", seat: [] as string[] }, steps: [{ label: "search", status: "doing" }, { label: "book", status: "todo" }] };

/** The agent's side: every accepted call goes to its record and to the pages that are open. */
function agent() {
  const surfaces = new SurfaceLedger(null), transcript: unknown[] = [], events: SurfaceEvent[] = [];
  let calls = 0;
  const show = showUiDoor({ surfaces, broadcast: event => events.push(event), toChat: () => undefined, tasks: () => undefined, progressFor: () => ({}) as never });
  return {
    events, transcript,
    async call(input: Record<string, unknown>, how: { background?: boolean } = {}) {
      const id = `call-${++calls}`, turnId = `turn-${calls}`, at = new Date(Date.UTC(2026, 11, 25, 10, 0, calls)).toISOString();
      transcript.push(how.background ? { role: "user", text: "[agent] a teammate wrote something", at } : { role: "user", fromPerson: true, text: `request ${calls}`, at });
      transcript.push({ kind: "blocks", role: "assistant", turnId, at, blocks: [{ type: "tool_use", id, name: "ShowUI", input: { surface: "trip", ...input } }] });
      const shown = await show({ agentId: "ada", agentName: "Ada", conversation: "main", surface: "trip", toolUseId: id, ...input });
      const refused = "error" in shown;
      transcript.push({ kind: "results", role: "user", at, blocks: [{ type: "tool_result", tool_use_id: id, content: refused ? shown.error : "Shown.", ...(refused ? { is_error: true } : {}) }] });
      return shown;
    },
    /** `GET /api/transcript` as the page asks for it. */
    read: (query = "requests=1") => JSON.parse(JSON.stringify(threadAnswer(toDisplayEntries(transcript, []), new URLSearchParams(query), asked => [...asked]))) as DisplayEntry[],
  };
}

type Item = { processor: MessageProcessor<never>; taken: string[]; closed: boolean; surface: unknown; done: { textContent: string } };

/** A tab with the conversation open. `storage` is the tab's own, so a reload is a new page over the same one. */
function page(storage = new Map<string, string>(), me: unknown = { principalId: "song" }) {
  let built = 0;
  class Counted extends MessageProcessor<never> { constructor(...args: ConstructorParameters<typeof MessageProcessor<never>>) { super(...args); built += 1; } }
  const cards = { surfaces: {} as Record<string, Item>, vendor: "ready", waiting: [] }, settings = { me };
  const el = (tag: string, cls?: string, text?: unknown) => Object.assign(fakeEl(tag, cls, text), { appendChild() {}, replaceChildren() {} });
  const globals: Record<string, unknown> = {
    chat: { agentId: "ada", conversation: "main" }, cards, settings, el, t: (key: string) => key, document: { createElement: () => ({}) }, console: { warn() {} },
    window: { A2UI: { MessageProcessor: Counted, catalog: showUiCatalog(), validation: STRICT_VALIDATION } },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } },
    vendorReady: (run: () => void) => run(), cardComments: () => ({}), setTimeout: () => 0, pressSurface() {},
  };
  const own = pageFunctions(["surfaceItem", "recordedSurface", "liveSurface", "showSurface", "surfaceBegins", "surfaceBegan", "surfaceCalls", "mountSurface", "startSurface", "takeSurfaceCalls",
    "surfaceData", "surfaceEntries", "enterSurface", "entriesKey", "surfaceHides", "keptEntries", "keepEntries"], globals);
  const item = () => Object.values(cards.surfaces)[0]!;
  return {
    own, item, settings, storage,
    read(entries: readonly DisplayEntry[]) {
      for (const entry of entries) if (entry.kind === "tools") for (const tool of entry.tools) if (tool.surface && !tool.isError) own.recordedSurface!(tool.surface);
      return this;
    },
    live(event: SurfaceEvent) { own.liveSurface!(JSON.parse(JSON.stringify(event))); },
    /** What an input element does when the person types or picks. */
    enter: (path: string, value: unknown) => { item().processor.getSurface("trip")!.dataModel.set(path, value); },
    data: () => JSON.parse(JSON.stringify(item().processor.getSurface("trip")!.dataModel.get("/"))) as typeof DATA,
    /** How many times a card was built from its start: each build is two processors. */
    built: () => built / 2,
    /** F5: the page says it is going away, and another takes its place in the same tab. */
    reload(me: unknown = settings.me) { own.keepEntries!(); return page(storage, me); },
  };
}

test("a refused press can be retried, a late receipt cannot replace the next step, and an uncertain send is not retried automatically", async () => {
  const ada = agent(), tab = page();
  await ada.call({ components: FORM, data: DATA });
  tab.read(ada.read());
  const item = tab.item(), action = { name: "send" };
  const sends: { resolve(value: unknown): void; reject(error: unknown): void }[] = [];
  const { pressSurface } = pageFunctions(["pressSurface"], {
    AbortSignal, t: (key: string, vars?: { error?: string }) => vars?.error ?? key,
    postJson() {
      return new Promise((resolve, reject) => sends.push({ resolve, reject }));
    },
  });
  const first = pressSurface!(item, action);
  pressSurface!(item, action);
  assert.equal(sends.length, 1);
  sends[0]!.reject({ status: 409, data: { error: "Unavailable" } });
  await first;
  assert.equal(item.done.textContent, "Unavailable");
  const retry = pressSurface!(item, action);
  assert.equal(sends.length, 2);
  await ada.call({ patch: [{ path: "/steps/0/status", value: "done" }] });
  tab.read(ada.read());
  assert.equal(item.done.textContent, "");
  const next = pressSurface!(item, action);
  sends[2]!.reject(new Error("offline"));
  await next;
  sends[1]!.resolve({ accepted: true });
  await retry;
  assert.equal(item.done.textContent, "ui.next.card.unknown");
  assert.equal(sends.length, 3);
});

test("after a reload a card shows the data the agent has moved since it drew it, by `patch` and by `data`; a refused move is not shown", async () => {
  const ada = agent();
  await ada.call({ title: "Trip", components: FORM, data: DATA });
  await ada.call({ patch: [{ path: "/steps/0/status", value: "done" }] });
  await ada.call({ data: { ...DATA, steps: [{ label: "search", status: "done" }, { label: "book", status: "doing" }] } });
  assert.ok("error" in await ada.call({ patch: [{ path: "steps", value: 1 }] }));
  const shown = page().read(ada.read());
  assert.deepEqual(shown.data().steps.map(step => step.status), ["done", "doing"], "the card went back to how it was first drawn");
  assert.equal(shown.built(), 1);
  assert.equal(shown.item().done.textContent, "", "and it draws without a complaint");
});

test("a read after the turn changes nothing on a card that took the calls live: not its data, not what the person entered, not the card itself", async () => {
  const ada = agent(), tab = page();
  await ada.call({ components: FORM, data: DATA });
  tab.live(ada.events[0]!);
  tab.enter("/form/name", "Mia"); tab.enter("/form/seat", ["w"]);
  // Drawn again and moved, as an agent does while it works; the record of each used to be a whole new card.
  await ada.call({ components: FORM, data: { ...DATA, steps: [{ label: "search", status: "done" }] } });
  tab.live(ada.events[1]!); tab.live(ada.events[1]!);
  const card = tab.item().surface;
  tab.read(ada.read()).read(ada.read());
  assert.deepEqual(tab.data(), { form: { name: "Mia", seat: ["w"] }, steps: [{ label: "search", status: "done" }] });
  assert.equal(tab.item().surface, card, "the same card, so a field being typed in is not taken away");
  assert.equal(tab.built(), 1);
});

test("changing a form to a review step and back keeps local edits and replays only the latest tree", async () => {
  const ada = agent(), tab = page(), missed = page();
  await ada.call({ components: FORM, data: DATA });
  for (const view of [tab, missed]) {
    view.read(ada.read());
    view.enter("/form/name", "Mia");
  }
  await ada.call({ components: [{ id: "root", component: "Text", text: "Window" }], data: DATA });
  tab.live(ada.events[1]!);
  assert.equal(tab.item().done.textContent, "");
  assert.equal(tab.data().form.name, "Mia");
  await ada.call({ components: FORM, data: { ...DATA, form: { name: "", seat: ["w"] } } });
  tab.live(ada.events[2]!);
  for (const view of [tab, missed.read(ada.read()), tab.reload().read(ada.read())]) {
    assert.equal(view.item().done.textContent, "");
    assert.deepEqual(view.data().form, { name: "Mia", seat: ["w"] });
  }
  const cards = messagesOf("c1", 0, toDisplayEntries(ada.transcript, [], undefined, false, undefined, undefined, undefined, "v1"), "en")
    .flatMap(({ message }) => message.kind === "card" ? [message.card as { a2ui: string }] : []);
  assert.equal(cards.length, 3);
  for (const card of cards) assert.equal(proveSurface(JSON.parse(card.a2ui)), undefined, "each mobile snapshot draws independently");
});

test("a reload keeps what the person typed and picked, with the agent's latest data; where the agent has set the same field since, its value stands", async () => {
  const ada = agent(), tab = page();
  await ada.call({ components: FORM, data: DATA });
  tab.read(ada.read());
  tab.enter("/form/name", "Mia"); tab.enter("/form/seat", ["w"]);
  let next = tab.reload().read(ada.read());
  assert.deepEqual(next.data().form, { name: "Mia", seat: ["w"] });
  assert.deepEqual(next.data().steps, DATA.steps);
  // While the page is away the agent moves the steps, and picks the seat itself.
  const away = next.reload();
  await ada.call({ patch: [{ path: "/steps/0/status", value: "done" }, { path: "/form/seat", value: ["a"] }] });
  next = away.read(ada.read());
  assert.deepEqual(next.data(), { form: { name: "Mia", seat: ["a"] }, steps: [{ label: "search", status: "done" }, { label: "book", status: "todo" }] });
  assert.deepEqual(next.reload().read(ada.read()).data().form, { name: "Mia", seat: ["a"] }, "and again");
});

test("a page that missed a call while its stream was down takes it from the record, in its place, and keeps the person's entries", async () => {
  const ada = agent(), tab = page();
  await ada.call({ components: FORM, data: DATA });
  await ada.call({ patch: [{ path: "/steps/0/status", value: "done" }] });
  await ada.call({ patch: [{ path: "/steps/1/status", value: "doing" }] });
  tab.live(ada.events[0]!);
  tab.enter("/form/name", "Mia");
  tab.live(ada.events[2]!); // the second never came
  assert.equal(tab.data().steps[0]!.status, "doing");
  tab.read(ada.read());
  assert.deepEqual(tab.data().steps.map(step => step.status), ["done", "doing"]);
  assert.equal(tab.data().form.name, "Mia");
});

test("a missed call that set the field the person was filling in wins over what they typed before it was known; their other entries stay", async () => {
  for (const missed of [{ patch: [{ path: "/form/name", value: "Bo" }] }, { data: { ...DATA, form: { name: "Bo", seat: [] } } }]) {
    const ada = agent(), tab = page();
    await ada.call({ components: FORM, data: DATA });
    await ada.call(missed);
    await ada.call({ patch: [{ path: "/steps/1/status", value: "doing" }] });
    tab.live(ada.events[0]!);
    tab.enter("/form/name", "Mia"); tab.enter("/form/seat", ["w"]);
    tab.live(ada.events[2]!);
    assert.deepEqual(tab.read(ada.read()).data().form, { name: "Bo", seat: ["w"] });
  }
});

test("entries outlast more moves than the page is sent, over a reload and on a page whose stream was down; not a card begun again since", async () => {
  const ada = agent(), move = async () => { for (let n = 0; n <= SURFACE_CALLS_KEPT; n += 1) await ada.call({ patch: [{ path: "/steps/0/label", value: `step ${n}` }] }); };
  await ada.call({ components: FORM, data: DATA });
  const tab = page().read(ada.read()), asleep = page().read(ada.read());
  for (const each of [tab, asleep]) { each.enter("/form/name", "Mia"); each.enter("/form/seat", ["w"]); }
  await move();
  await ada.call({ patch: [{ path: "/form/seat", value: ["a"] }] });
  await move();
  for (const shown of [tab.reload().read(ada.read()), asleep.read(ada.read())]) {
    assert.deepEqual([shown.data().form, shown.data().steps[0]!.label], [{ name: "Mia", seat: ["a"] }, `step ${SURFACE_CALLS_KEPT}`]);
  }
  await ada.call({ close: true });
  await ada.call({ components: FORM, data: DATA });
  await move();
  for (const shown of [tab.reload().read(ada.read()), asleep.read(ada.read())]) assert.equal(shown.data().form.name, "", "another card with the same id");
});

test("a move the answer leaves out still counts: one folded away as somebody else's work, and one of a card drawn further back than the page reads", async () => {
  const ada = agent();
  await ada.call({ components: FORM, data: DATA });
  await ada.call({ patch: [{ path: "/steps/0/status", value: "done" }] }, { background: true });
  assert.ok(ada.read().some(entry => entry.kind === "background"), "the move is not in the thread itself");
  assert.equal(page().read(ada.read()).data().steps[0]!.status, "done");
  await ada.call({ patch: [{ path: "/steps/1/status", value: "doing" }] });
  const tail = ada.read("requests=1&tail=2");
  assert.equal(tail.filter(entry => entry.kind === "tools").length, 1, "only the last call is in this answer");
  assert.deepEqual(page().read(tail).data().steps.map(step => step.status), ["done", "doing"]);
});

test("a card moved many times is sent as its last moves over one whole card, and a page that was there all along builds it once", async () => {
  const ada = agent(), tab = page(), total = SURFACE_CALLS_KEPT * 3;
  await ada.call({ components: FORM, data: DATA });
  for (let n = 1; n <= total; n += 1) await ada.call({ patch: [{ path: "/steps/0/label", value: `step ${n}` }] });
  for (const event of ada.events) tab.live(event);
  tab.enter("/form/name", "Mia");
  const answer = ada.read(), cards = answer.flatMap(entry => entry.kind === "tools" ? entry.tools.flatMap(tool => tool.surface ? [tool.surface] : []) : []);
  assert.deepEqual(cards.flatMap(card => card.calls ? [card.calls.length] : []), [SURFACE_CALLS_KEPT], "once, where the card was last touched");
  assert.ok(cards.every(card => card.messages.length === 0 && card.moves === undefined), "and no whole card per call");
  tab.read(answer);
  assert.deepEqual([tab.data().steps[0]!.label, tab.data().form.name, tab.built()], [`step ${total}`, "Mia", 1]);
  assert.equal(page().read(answer).data().steps[0]!.label, `step ${total}`);
});

test("a card that is closed is gone after a reload; the id drawn again is another card, with nothing the person entered on the old one", async () => {
  const ada = agent(), tab = page();
  await ada.call({ components: FORM, data: DATA });
  tab.live(ada.events[0]!);
  tab.enter("/form/name", "Mia");
  await ada.call({ close: true });
  tab.live(ada.events[1]!);
  assert.ok(tab.item().closed);
  tab.live(ada.events[0]!); // told again, as a stream that comes back does: it does not come back to life
  assert.ok(tab.item().closed);
  assert.ok(page().read(ada.read()).item().closed);
  await ada.call({ components: FORM, data: DATA });
  tab.live(ada.events[2]!);
  for (const shown of [tab, tab.reload().read(ada.read())]) assert.deepEqual([shown.item().closed, shown.data().form.name], [false, ""]);
});

test("a record that does not draw does not replace the card the person is looking at (INV-3357)", async () => {
  const ada = agent(), tab = page();
  await ada.call({ components: FORM, data: DATA });
  tab.live(ada.events[0]!);
  tab.read(ada.read());
  const drawn = tab.item().surface;
  const begins = (id: string, component: string) => ({ call: id, messages: [{ version: "v0.9", createSurface: { surfaceId: "trip", catalogId: showUiCatalog().id } }, { version: "v0.9", updateComponents: { surfaceId: "trip", components: [{ id: "root", component, text: "hi" }] } }] });
  tab.own.recordedSurface!({ surfaceId: "trip", messages: [], calls: [begins("call-x", "NoSuchThing")] });
  assert.equal(tab.item().surface, drawn, "the card drawn live stays");
  assert.equal(tab.item().done.textContent, "", "no error put in its place");
  const built = tab.built();
  tab.own.recordedSurface!({ surfaceId: "trip", messages: [], calls: [begins("call-x", "NoSuchThing")] });
  assert.equal(tab.built(), built, "not tried again");
  tab.own.recordedSurface!({ surfaceId: "trip", messages: [], calls: [begins("call-y", "Text")] });
  assert.notEqual(tab.item().surface, drawn, "a later one that draws takes its place");
});

test("what was entered is kept for the person who entered it, and never where the card hides what is typed", async () => {
  const ada = agent();
  await ada.call({ components: FORM, data: DATA });
  const enter = () => { const tab = page().read(ada.read()); tab.enter("/form/name", "Mia"); return tab; };
  assert.equal(enter().reload({ principalId: "kim" }).read(ada.read()).data().form.name, "", "somebody else signed in in this tab");
  // The page reads who is here beside the conversation: when that answer comes second, the entries go in then.
  const early = enter().reload(null).read(ada.read());
  assert.equal(early.data().form.name, "");
  early.settings.me = { principalId: "song" };
  assert.equal(early.read(ada.read()).data().form.name, "Mia");

  const hidden = agent();
  await hidden.call({ components: [{ id: "root", component: "TextField", label: "PIN", variant: "obscured", value: { path: "/pin" } }], data: { pin: "" } });
  const tab = page().read(hidden.read());
  tab.enter("/pin", "4711");
  assert.equal((tab.reload().read(hidden.read()).data() as unknown as { pin: string }).pin, "");
  assert.equal(tab.storage.size, 0);

  // A card that came to hide its field while the page was away does not get what was typed before.
  const later = enter();
  await ada.call({ components: FORM.map(part => part.id === "name" ? { ...part, variant: "obscured" } : part), data: DATA });
  assert.equal(later.reload().read(ada.read()).data().form.name, "");
  // The word in a card's data hides nothing.
  const plain = agent();
  await plain.call({ components: FORM, data: { ...DATA, steps: [{ label: "obscured", status: "todo", variant: "obscured" }] } });
  const typed = page().read(plain.read());
  typed.enter("/form/name", "Mia");
  assert.equal(typed.reload().read(plain.read()).data().form.name, "Mia");
});

test("whatever the record holds, what the page is sent draws on its own processor", async () => {
  const ada = agent();
  await ada.call({ components: FORM, data: DATA });
  await ada.call({ data: { form: { name: "Bo", seat: [] } } });
  await ada.call({ components: FORM.map(component => component.id === "goLabel" ? { ...component, text: "Send it" } : component), data: DATA, patch: [{ path: "/note", value: null }] });
  const calls = ada.read().flatMap(entry => entry.kind === "tools" ? entry.tools.flatMap(tool => tool.surface?.calls ?? []) : []);
  assert.deepEqual(calls.map(row => row.call), ["call-1", "call-2", "call-3"]);
  assert.equal(proveSurface(calls.flatMap(row => row.messages) as A2uiMessage[]), undefined);
  // A phone draws each `card` whole, the later in place of the earlier: a call that only moved the data is one too.
  const cards = messagesOf("c1", 0, toDisplayEntries(ada.transcript, [], undefined, false, undefined, undefined, undefined, "v1"), "en").flatMap(({ message }) => message.kind === "card" ? [message.card as { a2ui: string }] : []);
  const drawn = new MessageProcessor([showUiCatalog()], undefined, { validationConfig: STRICT_VALIDATION });
  drawn.processMessages(JSON.parse(cards[1]!.a2ui));
  assert.deepEqual([cards.length, drawn.getSurface("trip")!.dataModel.get("/")], [3, { form: { name: "Bo", seat: [] } }]);
  // The page that watched it live was sent the very same.
  assert.deepEqual(calls.map(row => row.messages), JSON.parse(JSON.stringify(ada.events.map(event => event.messages))));
});
