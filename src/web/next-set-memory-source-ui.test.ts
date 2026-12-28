/**
 * Withdrawing a memory source on the rebuilt Settings → Memory (INV-2352): a line says where it was learned; Withdraw
 * source asks the server what it would stop and says so — how many lines, which, that the conversation stays and that
 * it cannot be undone — before anything is sent, and sends the preview's version. Who may is memory-routes.test.ts's.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_SET_MEMORY_JS } from "./next-set-memory-ui.ts";
import { tr } from "../i18n/messages.ts";

class Node {
  children: Node[] = [];
  dataset: Record<string, string> = {};
  handlers = new Map<string, () => void>();
  checked = false;
  hidden = false;
  type = "";
  disabled = false;
  rows = 0;
  style: Record<string, string> = {};
  value = "";
  constructor(readonly tag: string, public cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(name: string, run: () => void) { this.handlers.set(name, run); }
  setAttribute() {}
  replaceWith() {}
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).join(" "); }
  buttons(words: string): Node[] { return this.all().filter(node => node.tag === "button" && node.textContent === words); }
  press(words: string) { const found = this.buttons(words); assert.equal(found.length, 1, `one button "${words}"`); found[0]!.handlers.get("click")!(); }
}

const t = (key: string, args?: Record<string, unknown>) => tr(key, "en", args as Record<string, string>);
const line = (text: string, from: string[] | undefined, status = "live") =>
  ({ key: text, version: "v-" + text.length, at: "2026-09-01T00:00:00.000Z", kind: "fact", text, status, ...(from ? { from } : {}) });
const DETAIL = {
  own: [line("the deploy region is eu-west-1", ["message:region"]), { ...line("an older line", ["message:region"], "retracted"), retractedBy: "web:dana withdrew source message:region" }, line("taught by hand", undefined)],
  shared: [line("the team deploys to eu-west-1", ["message:region", "main@2026-09-01T10:00"])],
};

function page(answer: (path: string, body: Record<string, unknown>) => unknown) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [], reads: string[] = [], toasts: string[] = [];
  let view = new Node("main");
  let ada: unknown = DETAIL;
  const context = vm.createContext({
    next: { view: "settings" }, MSG: {}, t, el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""),
    clip: (text: string, limit: number) => (text.length > limit ? text.slice(0, limit) + "…" : text),
    canOperateInstallation: () => false, toast: (words: string) => toasts.push(words),
    failed: (error: Error) => toasts.push("failed: " + error.message),
    getJson: (path: string) => {
      reads.push(path);
      if (path === "/api/memory") return Promise.resolve({ agents: [{ agentId: "ada", agentName: "Ada", boxId: "b", live: 3, retracted: 1, held: 0 }, { agentId: "ben", agentName: "Ben", boxId: "b" }], boxes: [] });
      if (path.endsWith("agent=ben")) return Promise.resolve({ own: [line("Ben notes", undefined)] });
      if (path.startsWith("/api/memory/agent")) return Promise.resolve(structuredClone(ada));
      return Promise.resolve({ items: [] });
    },
    postJson: (path: string, body: Record<string, unknown>) => {
      posts.push({ path, body: structuredClone(body) });
      try { return Promise.resolve(answer(path, body)).then(result => {
        if (body.action === "withdraw" || path === "/api/memory/change") ada = result;
        return result;
      }); } catch (error) { return Promise.reject(error); }
    },
    render: () => { view = new Node("main"); vm.runInContext("renderMemoryPane(view)", Object.assign(context, { view })); },
  });
  vm.runInContext(NEXT_SET_MEMORY_JS, context);
  const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
  const open = async () => {
    vm.runInContext("render()", context); await settle();
    view.all().find(node => node.tag === "button" && node.text().includes("Ada"))!.handlers.get("click")!();
    await settle();
  };
  return { posts, reads, toasts, settle, open, get view() { return view; } };
}

function preview(view: Node, source: string) {
  const under = view.all().find(n => n.tag === "details" && n.all().some(row => row.value === source))!;
  const pick = under.all().find(row => row.value === source)!;
  pick.checked = true;
  pick.handlers.get("change")!();
  assert.ok(under.text().includes("Selected source: " + source));
  under.press(t("ui.next.memory.source.preview"));
}

const PREVIEW = { source: "message:region", version: "impact-1", own: [DETAIL.own[0]], shared: [DETAIL.shared[0]] };

test("Withdraw source says what stops, that the conversation stays and that it cannot be undone, and only then sends it", async () => {
  const at = page((path, body) => {
    if (body.action === "preview") return PREVIEW;
    return { ok: true, own: DETAIL.own.map(item => ({ ...item, status: "retracted" })), shared: DETAIL.shared.map(item => ({ ...item, status: "retracted" })) };
  });
  await at.open();
  assert.ok(at.view.all().some(n => n.tag === "summary" && n.text().includes("Review or withdraw sources (2)")));
  assert.equal(at.view.buttons(t("ui.next.memory.source.preview")).length, 2, "one preview per live line");
  assert.ok(at.view.buttons(t("ui.next.memory.source.preview")).every(button => button.disabled));
  const older = at.view.all().find(node => node.cls === "fact" && node.text().includes("an older line"))!;
  assert.match(older.text(), /withdrawn \(web:dana withdrew source message:region\)[\s\S]*Learned from: message:region/, "a withdrawn line says who withdrew it and where it came from");
  assert.doesNotMatch(older.text(), /Withdraw source/, "and offers nothing more to withdraw");

  const own = at.view.all().find(node => node.cls === "fact" && node.text().includes("eu-west-1") && !node.text().includes("team"))!;
  preview(own, "message:region"); await at.settle();
  assert.deepEqual(at.posts, [{ path: "/api/memory/source", body: { agent: "ada", action: "preview", source: "message:region" } }], "asked, not withdrawn");
  const ask = at.view.all().find(node => node.cls === "needbox")!;
  assert.match(ask.text(), /Withdraw source message:region\? 1 line\(s\) of its own memory and 1 line\(s\) it shares with its team/);
  assert.match(ask.text(), /the deploy region is eu-west-1[\s\S]*the team deploys to eu-west-1/, "the lines that will stop, by their words");
  assert.match(ask.text(), /The conversation itself stays on record[\s\S]*This cannot be undone\./);
  assert.equal(at.view.all().filter(node => node.cls === "needbox").length, 1, "asked beside the line it was pressed on, once");

  ask.press(t("ui.next.auto.cancel"));
  assert.equal(at.view.all().filter(node => node.cls === "needbox").length, 0);
  assert.equal(at.posts.length, 1, "Cancel sends nothing");

  assert.doesNotMatch(at.view.all().find(node => node.cls === "fact" && node.text().includes("taught by hand"))!.text(), /Learned from|Withdraw source/, "a line with no source offers none");

  preview(own, "message:region"); await at.settle();
  at.view.all().find(node => node.cls === "needbox")!.press(t("ui.next.memory.source.sure", { n: 2 })); await at.settle();
  assert.deepEqual(at.posts[2], { path: "/api/memory/source", body: { agent: "ada", action: "withdraw", source: "message:region", version: "impact-1" } });
  assert.ok(at.toasts.includes("Withdrew 2 line(s) learned from message:region."));
  assert.equal(at.view.buttons(t("ui.next.memory.source.preview")).length, 0, "what the server now holds is drawn: nothing live is left to withdraw");
  assert.ok(at.reads.filter(path => path === "/api/memory").length >= 2, "the counts are read again");
});

test("a source with nothing live left says so and asks nothing; a refusal is shown and the lines are read again", async () => {
  const empty = page(() => ({ ...PREVIEW, own: [], shared: [] }));
  await empty.open();
  preview(empty.view, "main@2026-09-01T10:00"); await empty.settle();
  assert.deepEqual(empty.toasts, [t("ui.next.memory.source.nothing")]);
  assert.equal(empty.view.all().filter(node => node.cls === "needbox").length, 0);
  assert.equal(empty.posts.length, 1, "nothing is withdrawn");

  const stale = page((path, body) => {
    if (body.action === "preview") return PREVIEW;
    throw new Error("the source impact changed since you previewed it; preview again");
  });
  await stale.open();
  preview(stale.view, "main@2026-09-01T10:00"); await stale.settle();
  const reads = stale.reads.length;
  stale.view.all().find(node => node.cls === "needbox")!.press(t("ui.next.memory.source.sure", { n: 2 })); await stale.settle();
  assert.match(stale.toasts.join(" "), /failed: the source impact changed since you previewed it/);
  assert.ok(stale.reads.slice(reads).some(path => path.startsWith("/api/memory/agent")), "the person sees what is true now, and decides again");
  assert.equal(stale.view.all().filter(node => node.cls === "needbox").length, 0);
});

test("filtering a long source list clears selection and previews only the newly selected source", () => {
  const root = new Node("div"), from = Array.from({ length: 24 }, (_, i) => "example-" + i);
  const requested: string[] = [];
  const ctx = vm.createContext({ root, from, t, failed: assert.fail, el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text),
    postJson: (_path: string, body: { source: string }) => { requested.push(body.source); return new Promise(() => {}); } });
  vm.runInContext(NEXT_SET_MEMORY_JS + '\nmemorySourceInto("a", "own", { status: "live", from }, root, root);', ctx);
  const search = root.all().find(n => n.type === "search")!;
  const first = root.all().find(n => n.type === "radio")!;
  first.checked = true;
  first.handlers.get("change")!();
  search.value = "absent";
  search.handlers.get("input")!();
  assert.equal(first.checked, false);
  assert.match(root.text(), /No matching sources/);
  assert.ok(root.buttons(t("ui.next.memory.source.preview"))[0]!.disabled);
  search.value = "EXAMPLE-23";
  search.handlers.get("input")!();
  assert.equal(root.all().filter(n => n.tag === "label" && !n.hidden).length, 1);
  preview(root, "example-23");
  assert.deepEqual(requested, ["example-23"]);
});

test("switching agents while a memory write settles keeps the selected agent's lines and recovery", async () => {
  for (const action of ["correct", "withdraw", "refuse"]) {
    let finish!: () => void;
    const at = page((_path, body) => body.action === "preview" ? PREVIEW : new Promise((resolve, reject) => {
      finish = () => action === "refuse" ? reject(new Error("version changed")) : resolve({ own: [line("Ada private", undefined)] });
    }));
    await at.open();
    if (action === "correct") {
      const row = at.view.all().find(n => n.cls === "fact" && n.text().includes("taught by hand"))!;
      row.press(t("ui.next.memory.correct"));
      at.view.press(t("ui.next.settings.save"));
    } else {
      preview(at.view, "message:region"); await at.settle();
      at.view.press(t("ui.next.memory.source.sure", { n: 2 }));
    }
    at.view.all().find(n => n.tag === "button" && n.text().includes("Ben"))!.handlers.get("click")!();
    await at.settle();
    assert.match(at.view.text(), /Ben notes/);
    finish(); await at.settle();
    assert.doesNotMatch(at.view.text(), /Ada private/);
    assert.match(at.view.text(), /Ben notes/);
    assert.equal(at.reads.filter(p => p.endsWith("agent=ada")).length, 1);
    assert.equal(at.posts.at(-1)?.body.agent, "ada");
  }
});
