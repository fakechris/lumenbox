/**
 * A routine's detail on the rebuilt Automation tab (INV-2352): a webhook routine's address and secret for an Admin —
 * the secret dots until Show, never in the row, a toast or a request it is not the answer to; New secret and Stop it
 * now asked before they are sent — and the mode switch, Observe → Let it run, for anyone who may drive agents.
 * Who the routes answer is automations.test.ts's.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { PAGE_READ_JS } from "./page-read.ts";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  disabled = false;
  hidden = false;
  title = "";
  style = {};
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  buttons(words: string): Node[] { return this.all().filter(node => node.tag === "button" && node.textContent === words); }
  press(words: string) { const found = this.buttons(words); assert.equal(found.length, 1, `one button "${words}"`); found[0]!.handlers.get("click")!(); }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
const SECRET = "whsec_" + "0".repeat(40); // a fixture's value, never a real one
const URL_ = "http://127.0.0.1:7777/hooks/hk_fixture01";
const ROUTINES = [
  { slug: "deploy-hook", name: "Deploy hook", kind: "webhook", paused: false, mode: "observe", modeDefaulted: false,
    observed: [{ at: "2026-11-28T09:00:00Z", would: "run as a-7f3e for a webhook call", agent: "a-7f3e" }] },
  { slug: "daily", name: "Daily report", kind: "schedule", schedule: "0 9 * * *", paused: false, mode: "auto", modeDefaulted: true, observed: [] },
  { slug: "launch-watch", name: "Launch watch", kind: "schedule", paused: false, mode: "auto", modeDefaulted: false, observed: [], nextRun: "2026-12-08T22:00:00Z",
    end: { until: "2026-12-16", maxRuns: 10, for: "t12" }, runsCounted: 3 },
  { slug: "trial-week", name: "Trial week", kind: "schedule", paused: false, mode: "auto", modeDefaulted: false, observed: [],
    end: { until: "2026-12-05" }, runsCounted: 7, ended: { code: "until", value: "2026-12-05", reason: "it was to run until 2026-12-05" } },
  { slug: "remind", name: "Remind", kind: "once", paused: false, mode: "auto", modeDefaulted: false, observed: [],
    ended: { code: "missed", value: "2026-12-08T09:00:00.000Z", reason: "it was to run once at 2026-12-08 09:00Z and could not run then or in the day after" } },
];

function page(role: "admin" | "driver" | "viewer", hook: Record<string, unknown> = {}, routines: readonly unknown[] = ROUTINES, waiting: unknown[] = [], accept = true) {
  const reads: string[] = [], posts: Array<{ path: string; body: Record<string, unknown> }> = [], toasts: string[] = [], copied: string[] = [];
  let offline = false;
  let poll: () => void = () => assert.fail("no poll");
  let view = new Node("main");
  const context = vm.createContext({
    window: { confirm: () => accept }, readAgain: () => {},
    settings: { routines: null, me: { role } }, boxes: { state: { connected: true } }, next: { view: "auto", agents: { "a-7f3e": { name: "Ada" } } }, chat: {},
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, MSG: {}, initial: () => "D",
    canOperateInstallation: () => role === "admin", canDriveAgents: () => role !== "viewer",
    toast: (words: string) => toasts.push(words), failed: (error: Error) => { throw error; },
    navigator: { clipboard: { writeText: (text: string) => { copied.push(text); return Promise.resolve(); } } },
    setTimeout: (fn: () => void) => { poll = fn; return 1; }, clearTimeout: () => {},
    getJson: (path: string) => {
      reads.push(path);
      if (offline) return Promise.reject(new Error("offline"));
      if (path === "/api/schedules") return Promise.resolve({ schedules: structuredClone(routines), runnerAgents: [] });
      if (path === "/api/hooks") return Promise.resolve({ hooks: [{ slug: "deploy-hook", url: URL_, secret: SECRET, previousUntil: null, fired: 2, ...hook }], reachable: true });
      return Promise.resolve({ runs: [], waiting });
    },
    postJson: (path: string, body: Record<string, unknown>) => { posts.push({ path, body: JSON.parse(JSON.stringify(body)) }); return Promise.resolve({ ok: true }); },
    render: () => { view = new Node("main"); vm.runInContext("renderAuto(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(PAGE_READ_JS + "\n" + NEXT_AUTO_JS, context);
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  const draw = () => { vm.runInContext("render()", context); return view; };
  const row = (name: string) => view.all().find(node => node.cls === "row" && node.text().includes(name))!;
  const open = async (name: string) => { row(name).children[0]!.handlers.get("click")!(); await settle(); return view; };
  const historical = () => vm.runInContext('next.mine = [{receiptCheck: { count: 1 }, place: { routine: "daily", boxId: "east" }}]', context);
  const land = () => { vm.runInContext('auto.open = "daily"; auto.targetBox = "east"; render()', context); };
  return { setOffline: (down: boolean) => { offline = down; }, reason: vm.runInContext("runReason", context), poll: () => poll(), reads, posts, toasts, copied, settle, draw, row, open, land, historical, get view() { return view; } };
}

test("an Admin opens a webhook routine and sees its address; the secret only on Show, and New secret and Stop it now are asked first", async () => {
  const at = page("admin", { previousUntil: "2099-01-01T00:00:00Z" });
  at.draw(); await at.settle();
  assert.ok(!at.reads.includes("/api/hooks"), "nothing about a hook is read until a webhook routine is opened");
  let view = await at.open("Deploy hook");
  assert.match(view.text(), new RegExp(URL_.replace(/[.?]/g, "\\$&")));
  assert.ok(!view.text().includes(SECRET), "the secret is dots until a person asks for it");
  assert.ok(!at.row("Deploy hook").text().includes(URL_), "the row itself carries neither the address nor the secret");

  view.press(t("ui.next.auto.hook.show"));
  view = at.view;
  assert.equal(view.all().filter(node => node.textContent === SECRET).length, 1, "shown once, in its own field");
  view.press(t("ui.next.auto.hook.hide"));
  assert.ok(!at.view.text().includes(SECRET));

  at.view.press(t("ui.next.auto.hook.copy")); await at.settle();
  assert.match(at.copied[0]!, /^curl -X POST http:\/\/127\.0\.0\.1:7777\/hooks\/hk_fixture01 \\\n {2}-H 'Authorization: Bearer whsec_0+'/);
  assert.ok(at.toasts.every(words => !words.includes(SECRET)), "no toast carries the secret");

  at.view.press(t("ui.next.auto.hook.rotate"));
  assert.equal(at.posts.length, 0, "New secret asks before it rotates");
  assert.match(at.view.text(), /Make a new secret for this routine\?/);
  at.view.press(t("ui.next.auto.cancel"));
  assert.doesNotMatch(at.view.text(), /Make a new secret/);
  at.view.press(t("ui.next.auto.hook.rotate"));
  const ask = at.view.all().find(node => node.cls === "needbox")!;
  ask.press(t("ui.next.auto.hook.rotate")); await at.settle();
  assert.deepEqual(at.posts[0], { path: "/api/hooks/rotate", body: { slug: "deploy-hook" } });
  assert.equal(at.reads.filter(path => path === "/api/hooks").length, 2, "the address and secret are read afresh after a rotation");

  assert.match(at.view.text(), /The old secret works until/);
  at.view.press(t("ui.next.auto.hook.revoke"));
  assert.equal(at.posts.length, 1, "Stop it now asks first");
  at.view.all().find(node => node.cls === "needbox")!.press(t("ui.next.auto.hook.revoke")); await at.settle();
  assert.deepEqual(at.posts[1], { path: "/api/hooks/revoke-previous", body: { slug: "deploy-hook" } });
  assert.ok(at.toasts.every(words => !words.includes(SECRET)));
  assert.ok(at.posts.every(post => !JSON.stringify(post).includes(SECRET)), "the secret is sent nowhere");
});

test("a routine in observe says what it would have done and offers Let it run; one that runs offers Observe; a viewer gets neither switch", async () => {
  const at = page("driver");
  at.draw(); await at.settle();
  const watching = page("driver", {}, [{ ...ROUTINES[1], mode: "observe", modeDefaulted: false }]);
  watching.draw(); await watching.settle();
  assert.equal(watching.row("Daily report").buttons(t("ui.next.auto.run")).length, 0);
  assert.equal(at.row("Daily report").buttons(t("ui.next.auto.run")).length, 1);
  assert.match(at.row("Deploy hook").text(), /Recording only/, "the row says it only records");
  assert.ok(at.row("Daily report").text().includes(t("ui.next.auto.time.daily")));
  assert.doesNotMatch(at.row("Daily report").text(), /Recording only|Off/);
  let view = await at.open("Deploy hook");
  assert.match(view.text(), /Would have run as Ada once · /, "in the reader's words, by the agent's name (INV-2398)");
  assert.doesNotMatch(view.text(), /a-7f3e|webhook call/, "not the host's line, not the agent's id");
  assert.match(view.text(), /Only an Admin sees this routine's address and secret/);
  assert.ok(!at.reads.includes("/api/hooks"), "a member is not sent to a route that would refuse them");
  view.press(t("ui.next.auto.mode.letRun")); await at.settle();
  assert.deepEqual(at.posts[0], { path: "/api/schedules/mode", body: { slug: "deploy-hook", mode: "auto" } });

  view = await at.open("Daily report");
  assert.ok(view.text().includes(t("ui.next.auto.mode.defaulted")));
  view.press(t("ui.next.auto.mode.observe")); await at.settle();
  assert.deepEqual(at.posts[1], { path: "/api/schedules/mode", body: { slug: "daily", mode: "observe" } });

  const watcher = page("viewer");
  watcher.draw(); await watcher.settle();
  view = await watcher.open("Deploy hook");
  assert.equal(view.buttons(t("ui.next.auto.mode.letRun")).length + view.buttons(t("ui.next.auto.mode.observe")).length, 0);
});

test("a routine with an end shows it — the day, the runs so far, the task it is for — and one that reached it says Ended and why (INV-2654)", async () => {
  const at = page("driver");
  at.draw(); await at.settle();
  assert.doesNotMatch(at.row("Launch watch").text(), /Ended/, "one still running is not marked");
  assert.match(at.row("Trial week").text(), /Ended/, "the row of one that is over says so");
  assert.doesNotMatch(at.row("Trial week").text(), /Runs when its event arrives/, "and does not read as a routine waiting for an event");
  let view = await at.open("Launch watch");
  assert.match(view.text(), /Ends: until 2026-12-16 · after 10 runs \(3 so far\) · when task t12 closes\./);
  view = await at.open("Trial week");
  assert.match(view.text(), /Ended: it was to run until 2026-12-05\. It will not run again; change the end in its file to run it longer\./);
  view = await at.open("Daily report");
  assert.doesNotMatch(view.text(), /Ends:|Ended:/, "a routine with no end says nothing of one");
  // A one-time routine whose time passed without a run (INV-2854): not an empty next run, and not "ended" with an end to change.
  assert.match(at.row("Remind").text(), /Missed/);
  assert.doesNotMatch(at.row("Remind").text(), /Ended|Runs when its event arrives/);
  view = await at.open("Remind");
  assert.match(view.text(), /Missed: it was to run once at .* and could not run then or in the day after\. It will not run by itself; if it is still wanted, run it by hand, or give it a new time in its file\./);
});

test("same-name processes and their open histories stay in their own sandbox", async () => {
  const rows = ["east", "west"].map(boxId => ({
    ...ROUTINES[1], boxId, name: "Collect " + boxId, process: { name: "Triage", owners: ["Ada", "Max"], role: "Collector" },
    lastResult: { text: "Checked " + boxId }
  }));
  const landing = page("driver", {}, rows);
  landing.land(); await landing.settle();
  assert.match(landing.reads.at(-1)!, /boxId=east/);
  const at = page("driver", {}, rows);
  at.draw(); await at.settle();
  assert.match(at.view.text(), /Triage · east · Ada, Max/);
  assert.match(at.row("Collect west").text(), /Collector.*Checked west/);
  await at.open("Collect west");
  assert.deepEqual(at.reads.filter(path => path.includes("/runs?")).map(path => new URL(path, URL_).searchParams.get("boxId")), ["west"]);
  await at.open("Collect east");
  assert.match(at.reads.at(-1)!, /boxId=east/);
});

test("a removed routine still opens the exact Box's receipt history without synthesizing a run action", async () => {
  const at = page("admin", {}, []);
  at.draw(); await at.settle();
  at.historical(); at.land(); await at.settle();
  assert.ok(at.reads.includes("/api/schedules/runs?slug=daily&boxId=east&limit=10"));
  assert.equal(at.view.buttons(t("ui.next.auto.run")).length, 0);
  assert.equal(at.posts.length, 0);
});

test("the open schedule list follows the first addition, pause changes and removal in another window", async () => {
  const rows = [{ ...ROUTINES[1], paused: true }];
  const daily = rows.pop()!;
  const at = page("admin", {}, rows);
  at.draw(); await at.settle();
  assert.equal(at.row("Daily report"), undefined);
  rows.push(daily);
  at.poll(); await at.settle();
  assert.ok(at.row("Daily report").buttons(t("ui.app.turn-on")).length);
  daily.paused = false;
  at.poll(); await at.settle();
  assert.ok(at.row("Daily report").buttons(t("ui.next.auto.pause")).length);
  rows.pop();
  at.poll(); await at.settle();
  assert.equal(at.row("Daily report"), undefined);
  assert.equal(at.posts.length, 0);
});

test("a rehearsal ending updates the matching row even without a webhook or a new scheduled time", async () => {
  const daily = { ...ROUTINES[1], running: true, boxId: "east" };
  const at = page("admin", {}, [daily, { ...daily, boxId: "west", name: "Western report" }]);
  at.draw(); await at.settle();
  assert.ok(at.row("Daily report").text().includes(t("ui.next.auto.outcome.running")));
  daily.running = false;
  at.setOffline(true);
  at.poll(); await at.settle();
  assert.ok(at.row("Daily report").text().includes(t("ui.next.auto.outcome.running")));
  at.setOffline(false);
  at.poll(); await at.settle();
  assert.ok(!at.row("Daily report").text().includes(t("ui.next.auto.outcome.running")));
  assert.ok(at.row("Western report").text().includes(t("ui.next.auto.outcome.running")));
  daily.running = true;
  at.poll(); await at.settle();
  assert.ok(at.row("Daily report").text().includes(t("ui.next.auto.outcome.running")));
  assert.equal(at.reason({ outcome: "failed", reason: "Could not resolve authentication method. Expected one of apiKey" }), t("ui.next.auto.modelCredentials"));
  assert.equal(at.reason({ outcome: "failed", reason: "offline" }), "offline");
  assert.equal(at.reason({ outcome: "observed", agentName: "Ada", reason: "would have: run as a-7f3e" }), t("ui.next.auto.observedAs", { name: "Ada" }));
  assert.equal(at.posts.length, 0);
});

test("the open automation list follows waiting events until the backlog clears", async () => {
  const hook = { ...ROUTINES[0], pendingPushes: 2, oldestPushMs: 10000 };
  const at = page("admin", {}, [hook]);
  at.draw(); await at.settle();
  assert.ok(at.view.text().includes(t("ui.next.auto.pendingPushes", { n: 2, age: 10 })));
  hook.oldestPushMs += 20000;
  at.poll(); await at.settle();
  assert.ok(at.view.text().includes(t("ui.next.auto.pendingPushes", { n: 2, age: 30 })));
  hook.pendingPushes = 0;
  at.poll(); await at.settle();
  assert.ok(!at.view.text().includes(t("ui.next.auto.pendingPushes", { n: 2, age: 30 })));
});

test("a standalone routine shows its delivery outcome without printing the undelivered draft", async () => {
  for (const [delivery, expected] of [["unconfirmed", "Delivery unconfirmed"], ["queued", "Queued for delivery"], ["delivered", "Delivered"]] as const) {
    const at = page("driver", {}, [{ ...ROUTINES[1], lastResult: { delivery, text: "private detail" } }]);
    at.draw(); await at.settle();
    assert.ok(at.row("Daily report").text().includes(expected));
    assert.doesNotMatch(at.view.text(), /private detail/);
  }
});

test("a saved report without a destination does not imply delivery", async () => {
  const at = page("driver", {}, [{ ...ROUTINES[1], lastResult: { result: "done", reportTarget: "history", text: "private detail" } }]);
  at.draw(); await at.settle();
  assert.match(at.row("Daily report").text(), /No automatic delivery configured/);
  assert.doesNotMatch(at.view.text(), /private detail/);
});

test("a private status is distinct from a delivered report", async () => {
  for (const ownerStatus of ["saved", "unconfirmed"]) {
    const at = page("driver", {}, [{ ...ROUTINES[1], lastResult: { ownerStatus, result: "done", text: "No full report" } }]);
    at.draw(); await at.settle();
    const text = at.row("Daily report").text();
    assert.match(text, /No full report/);
    assert.match(text, ownerStatus === "saved" ? /Only a status notice/ : /status notice unconfirmed/);
    assert.doesNotMatch(text, /Delivered/);
  }
});

test("one confirmation for a batch, no delivery or new action included (INV-3600)", async () => {
  const effects = Array.from({ length: 38 }, (_, i) => ({ ids: [], run: "run" + i, receipt: { kind: "effect", id: "effect" + i } }));
  const waiting = [...effects, { ids: [], run: "send", receipt: { kind: "send", id: "delivery" } }];
  for (const accept of [false, true]) {
    const at = page("driver", {}, ROUTINES, waiting, accept);
    at.draw(); await at.settle();
    const view = await at.open("Daily report");
    assert.equal(view.all().filter(node => node.cls === "effect-checks").length, 1);
    view.press("Leave 38 actions unverified");
    await at.settle();
    assert.deepEqual(at.posts, accept ? [{ path: "/api/schedules/receipt", body: { slug: "daily", leaveUnknown: effects.map(item => item.receipt.id) } }] : []);
  }
});
