/**
 * The work panel's reads (INV-2853, 04-F16): a read is installed only if it is the newest one asked for the work it
 * was asked for. "The same work" is not enough: an older read of it, answered last, put the work back as it was
 * before the person acted on it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_PANEL_JS } from "./next-panel-ui.ts";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function panelPage() {
  const reads: { url: string; resolve: (got: unknown) => void }[] = [];
  const drawn: string[] = [];
  const c = vm.createContext({
    getJson: (url: string) => new Promise(resolve => reads.push({ url, resolve })), failed() {},
    setTimeout: () => 0, clearTimeout() {},
  });
  vm.runInContext(NEXT_PANEL_JS, c);
  c.renderPanel = () => { drawn.push(`${c.panel.task?.status}/${c.panel.steps.length}`); };
  const answer = async (read: { resolve: (got: unknown) => void }, got: unknown) => { read.resolve(got); await tick(); };
  const item = (id: string) => reads.filter(read => read.url.includes("/api/tasks/item") && read.url.includes(`task=${id}`));
  const steps = (id: string) => reads.filter(read => read.url.includes("/api/tasks/execution") && read.url.includes(`task=${id}`));
  return { c, reads, drawn, answer, item, steps, run: (code: string) => vm.runInContext(code, c) };
}

test("two reads of the same work answered out of order: the older one, arriving last, does not put the work back as it was", async () => {
  const p = panelPage();
  p.run(`panel.taskId = "t12"`);
  p.run("loadPanel()"); // an event asked for it
  p.run("loadPanel()"); // then the person accepted it, and the panel read it again
  const [older, newer] = p.item("t12");
  await p.answer(newer!, { task: { id: "t12", status: "done" } });
  await p.answer(older!, { task: { id: "t12", status: "review" } });
  assert.equal(p.run("panel.task.status"), "done", "the buttons of a review that is over do not come back");
  assert.deepEqual(p.drawn, ["done/0"], "and the older answer draws nothing");
});

test("the second read of a panel, its steps, is held to the same rule; another work's answers never land", async () => {
  const p = panelPage();
  p.run(`panel.taskId = "t12"`);
  p.run("loadPanel()");
  await p.answer(p.item("t12")[0]!, { task: { id: "t12", status: "doing" } });
  const stale = p.steps("t12")[0]!; // asked for, not yet answered
  p.run("loadPanel()");
  await p.answer(p.item("t12")[1]!, { task: { id: "t12", status: "doing" } });
  await p.answer(p.steps("t12")[1]!, { steps: [{ kind: "tool" }, { kind: "tool" }], total: 2 });
  await p.answer(stale, { steps: [{ kind: "tool" }], total: 1 });
  assert.equal(p.run("panel.steps.length"), 2, "the older page of steps, arriving last, is dropped");
  // The panel moves to other work while a read of the first is out.
  p.run("loadPanel()");
  p.run(`panel.taskId = "t34"; panel.task = null; panel.steps = []`);
  p.run("loadPanel()");
  await p.answer(p.item("t12")[2]!, { task: { id: "t12", status: "doing" } });
  assert.equal(p.run("panel.task"), null, "t12's answer is not t34's panel");
  await p.answer(p.item("t34")[0]!, { task: { id: "t34", status: "review" } });
  assert.equal(p.run("panel.task.id"), "t34");
});

test("a delivery lands on the current task read, never on a late history response from the same task", async () => {
  const p = panelPage(), landed: string[] = [];
  p.c.diag = {};
  p.c.$ = () => ({ replaceChildren() {}, focus() {} });
  const open = (name: string) => p.c.openPanel("t12", { isConnected: true, scrollIntoView: () => landed.push(name) });
  const task = { task: { id: "t12", status: "done" } };
  open("first");
  await p.answer(p.item("t12")[0]!, task);
  const beforeHistory = landed.slice();
  open("second");
  await p.answer(p.item("t12")[1]!, task);
  await p.answer(p.steps("t12")[1]!, { steps: [] });
  await p.answer(p.steps("t12")[0]!, { steps: [] });
  assert.deepEqual(landed, ["first", "second"]);
  assert.deepEqual(beforeHistory, ["first"]);
});

test("continuous events cannot defer the first panel read or supersede an outstanding event read forever", async () => {
  const p = panelPage();
  p.run(`panel.taskId = "t12"; var timers = new Map(), clock = 0;
    setTimeout = fn => { timers.set(++clock, fn); return clock; };
    clearTimeout = id => timers.delete(id);
    function advance() { const jobs = Array.from(timers.values()); timers.clear(); jobs.forEach(fn => fn()); }
    panelChanged("t12"); panelChanged("t12");`);
  assert.equal(p.run("timers.has(1)"), true);
  p.run('advance(); panelChanged("t12"); advance()');
  assert.equal(p.item("t12").length, 1);
  await p.answer(p.item("t12")[0]!, { task: { id: "t12", status: "review" } });
  await p.answer(p.steps("t12")[0]!, { steps: [] });
  p.run("advance()");
  assert.equal(p.item("t12").length, 2);
  await p.answer(p.item("t12")[1]!, { task: { id: "t12", status: "done" } });
  assert.equal(p.run("panel.task.status"), "done");
});
