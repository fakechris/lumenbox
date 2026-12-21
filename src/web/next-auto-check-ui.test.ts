/**
 * A routine's check on the rebuilt Automation tab (INV-2653): an open routine that names one says whether it is relied
 * on yet, Try the check sends one request and shows both answers the script gave, and a viewer is offered nothing.
 * What the route does is routine-check.test.ts's; the page is drawn here over the fake DOM next-auto-hooks-ui.test.ts uses.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_AUTO_JS } from "./next-auto-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  handlers = new Map<string, () => void>();
  disabled = false;
  title = "";
  style = {};
  className = "";
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  replaceChildren(...children: Node[]) { this.children = children; }
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);

function page(role: "driver" | "viewer", hostOutbound = false, binding?: string, quietSeed = false) {
  const posts: { path: string; body: unknown }[] = [];
  // The server's state: untried until the one trial, which a cursor-keeping script answers run, then skip.
  let check: Record<string, unknown> = { path: "check.sh", ready: false, failures: 0 };
  let view = new Node("main");
  const context = vm.createContext({
    settings: { routines: null, me: { role } }, boxes: { state: { connected: true } }, next: { view: "auto", agents: {} }, chat: {},
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, MSG: { "ui.next.auto.outcome.unchanged": true, "ui.next.auto.outcome.done": true }, initial: () => "O",
    canOperateInstallation: () => false, canDriveAgents: () => role !== "viewer",
    toast: () => {}, failed: (error: Error) => { throw error; }, setTimeout: () => 0, clearTimeout: () => {},
    getJson: (path: string) => Promise.resolve(path === "/api/schedules"
      ? { defaultBox: "ops", schedules: [{ hostOutbound, slug: "order-watch", name: "Order watch", kind: "schedule", paused: false, mode: "auto", modeDefaulted: false, observed: [], check }], runnerAgents: [] }
      : { runs: [{ at: "2026-12-07T09:20:00Z", outcome: "unchanged" }, { at: "2026-12-07T09:10:00Z", outcome: "done", check: "failed", checkSaid: "it exited 6" }] }),
    postJson: (path: string, body: unknown) => {
      posts.push({ path, body: JSON.parse(JSON.stringify(body)) });
      if (path === "/api/schedules/review") return Promise.resolve({ agent: "ada", contentHash: "version1",
        binding, routes: binding ? [] : [{ action: "send_alert", channel: "team", target: "room" }] });
      if (quietSeed) {
        check = { path: "check.sh", ready: false, failures: 0, triedUnchanged: "2026-12-07T09:00:01Z" };
        return Promise.resolve({ ok: true, tried: [{ verdict: "unchanged" }, { verdict: "unchanged" }], check });
      }
      check = { path: "check.sh", ready: true, failures: 0, triedChanged: "2026-12-07T09:00:00Z", triedUnchanged: "2026-12-07T09:00:01Z" };
      return Promise.resolve({ ok: true, tried: [{ verdict: "changed", said: "1 new order" }, { verdict: "unchanged" }], check });
    },
    render: () => { view = new Node("main"); vm.runInContext("renderAuto(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_AUTO_JS, context);
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
  const open = async () => { vm.runInContext("render()", context); await settle(); view.all().find(node => node.cls === "row")!.children[0]!.handlers.get("click")!(); await settle(); };
  const tryButton = () => view.all().filter(node => node.tag === "button" && node.textContent === t("ui.next.auto.check.try"));
  return { posts, settle, open, tryButton, button: (key: string) => view.all().find(node => node.tag === "button" && node.textContent.startsWith(t(key))), text: () => view.text() };
}

test("an open routine with a check says it is not relied on yet; Try the check shows both answers and then that it is relied on", async () => {
  const at = page("driver");
  await at.open();
  assert.match(at.text(), /Check: check\.sh\. Once relied on, it runs/);
  assert.match(at.text(), /Not relied on yet: it has not been tried\. Until then it is not run and every timed window starts its turn as before/,
    "where the check stands is on the routine itself, and that the routine still runs (INV-2874)");
  assert.match(at.text(), /Nothing new/, "a window that found nothing is its own word in the history, not Skipped");
  assert.match(at.text(), /Done · check failed, ran anyway: it exited 6/, "and a run started although the check failed says so on its row");
  assert.equal(at.tryButton().length, 1);
  at.tryButton()[0]!.handlers.get("click")!();
  await at.settle();
  assert.deepEqual(at.posts, [{ path: "/api/schedules/check", body: { slug: "order-watch" } }], "one request, naming the routine");
  assert.match(at.text(), /With nothing seen: run · 1 new order/);
  assert.match(at.text(), /Again straight after: skip/);
  assert.match(at.text(), /Relied on: it has been tried and seen to say run and to say skip\./);
});

test("a trial whose run with nothing seen said skip says why it can never be relied on and what to change (INV-2875)", async () => {
  const at = page("driver", false, undefined, true);
  await at.open();
  at.tryButton()[0]!.handlers.get("click")!();
  await at.settle();
  assert.match(at.text(), /With nothing seen: skip/);
  assert.match(at.text(), /it said skip; it should say run there\. Keep what it has seen in the directory it is given/);
  assert.match(at.text(), /Not relied on yet: it has not been seen to say run/);
});

test("a viewer reads where a routine's check stands and is not offered the trial", async () => {
  const at = page("viewer");
  await at.open();
  assert.match(at.text(), /Not relied on yet/);
  assert.equal(at.tryButton().length, 0);
});

test("an owner can inspect a declared route and grant just that version without sending or replaying", async () => {
  for (const at of [page("driver"), page("viewer", true)]) {
    await at.open();
    assert.equal(at.button("ui.next.review.routes"), undefined);
  }
  const at = page("driver", true);
  await at.open();
  at.button("ui.next.review.routes")!.handlers.get("click")!();
  await at.settle();
  assert.equal(at.posts.length, 1);
  assert.match(at.text(), /send_alert · team · room/);
  at.button("ui.next.review.grantRoute")!.handlers.get("click")!();
  await at.settle();
  assert.deepEqual(at.posts.map(post => post.body), [
    { action: "routes", slug: "order-watch", boxId: "ops" },
    { action: "grantRoute", slug: "order-watch", boxId: "ops", agent: "ada", contentHash: "version1", operation: "send_alert", channel: "team", target: "room" },
  ]);
  assert.match(at.text(), /Granted without sending/);
});

test("a removed declaration requires a separate release with the reviewed binding and version", async () => {
  const at = page("driver", true, "binding-1");
  await at.open();
  at.button("ui.next.review.routes")!.handlers.get("click")!();
  await at.settle();
  assert.equal(at.posts.length, 1);
  assert.equal(at.button("ui.next.review.grantRoute"), undefined);
  at.button("ui.next.review.releaseRoutes")!.handlers.get("click")!();
  await at.settle();
  assert.deepEqual(at.posts[1]?.body, { action: "releaseRoutes", slug: "order-watch", boxId: "ops",
    agent: "ada", contentHash: "version1", binding: "binding-1" });
  assert.match(at.text(), /Normal permissions restored/);
});
