/**
 * The folded line of work in a thread (INV-3303): what it says without being opened, what a run of looking is inside it,
 * that a step opens on the whole of what came back, and the lines that are not steps at all.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { NEXT_FOLD_JS } from "./next-fold-ui.ts";

class Node {
  children: Node[] = []; dataset: Record<string, string> = {}; clicks: (() => void)[] = []; type = "";
  constructor(readonly tag: string, readonly cls = "", public textContent = "") {}
  appendChild(child: Node) { this.children.push(child); }
  addEventListener(_: string, run: () => void) { this.clicks.push(run); }
  all(): Node[] { return [this, ...this.children.flatMap(child => child.all())]; }
  text(): string { return this.all().map(node => node.textContent).filter(Boolean).join(" | "); }
  of(cls: string): Node[] { return this.all().filter(node => node.cls === cls); }
}

function page(rows: unknown[] = [], shows: (conversation?: string) => boolean = () => true) {
  const opened: string[] = [];
  const t = (key: string, vars?: Record<string, unknown>) => key.replace("ui.next.chat.", "") + (vars ? `(${Object.values(vars).join("|")})` : "");
  const context = vm.createContext({
    el: (tag: string, cls?: string, text?: string) => new Node(tag, cls, text ?? ""), t, tCount: (key: string, n: number) => t(key, { n }),
    clip: (text: string, limit: number) => { const flat = String(text ?? "").replace(/\s+/g, " "); return flat.length > limit ? flat.slice(0, limit) + "…" : flat; },
    clock: (iso: string) => iso.slice(11, 16), bytes: (size: number) => `${size} B`, Date, Math, String, Object,
    chat: { agentId: "ada" }, taskRows: () => rows, sessionShows: shows, openReviewPane: (id: string) => { opened.push(id); },
  });
  vm.runInContext(NEXT_FOLD_JS.replaceAll("{{@locale}}", "en"), context);
  return { run: <T>(code: string) => vm.runInContext(code, context) as T, context, opened };
}

const AT = (seconds: number) => new Date(Date.UTC(2026, 10, 20, 9, 0, seconds)).toISOString();
const look = (n: number) => ({ name: "read_file", phrase: { en: "reading a file" }, detail: `/w/notes-${n}.md`, at: AT(n), toolUseId: `r${n}` });

test("the fold's line says how long to the second, how many steps and how many went wrong, without being opened", () => {
  const { context } = page();
  const fold = (steps: unknown[], from: string, to: string) => (context.stepsFold as (...args: unknown[]) => Node)(steps, from, to, "k");
  const quick = fold([{ name: "bash", detail: "date" }], AT(0), AT(3)), slow = fold([{ name: "bash", detail: "npm test" }], AT(0), AT(50));
  assert.equal(quick.children[0]!.children[0]!.textContent, "workedSeconds(3)");
  assert.equal(slow.children[0]!.children[0]!.textContent, "workedSeconds(50)", "three seconds and fifty are told apart");
  const mixed = fold([{ name: "bash", detail: "a" }, { name: "bash", detail: "b", isError: true }, { note: true, text: "trying another way" }, { name: "bash", detail: "c", isError: true }], AT(0), AT(134));
  assert.deepEqual(mixed.children[0]!.children.map(node => [node.cls, node.textContent]), [["", "workedMinSec(2|14)"], ["fold-n", "steps(3)"], ["fold-bad", "stepsWrong(2)"]], "a note between steps is not a step");
  assert.equal(quick.children[0]!.children.length, 2, "nothing went wrong: nothing says so");
  // Entries without times: the line says how many steps, once.
  assert.deepEqual(fold([{ name: "bash", detail: "a" }, { name: "bash", detail: "b" }], "", "").children[0]!.children.map(node => node.textContent), ["steps(2)"]);
});

test("four or more steps in a row that only look are one line; fewer, or one that failed among them, are not", () => {
  const { context } = page();
  const fold = (steps: unknown[]) => (context.stepsFold as (...args: unknown[]) => Node)(steps, AT(0), AT(60), "k");
  const many = fold([{ name: "bash", detail: "ls" }, look(1), look(2), look(3), look(4), look(5), { name: "edit_file", detail: "x" }]);
  const group = many.of("fold-group");
  assert.equal(group.length, 1);
  assert.equal(group[0]!.children[0]!.textContent, "looked(5)");
  assert.equal(group[0]!.children[1]!.children.length, 5, "opened, every one of them is there");
  assert.equal(many.children[1]!.children.length, 3, "the command, the looking, the edit");
  assert.equal(fold([look(1), look(2), look(3)]).of("fold-group").length, 0, "three are read as three");
  const broken = fold([look(1), look(2), { ...look(3), isError: true }, look(4), look(5)]);
  assert.equal(broken.of("fold-group").length, 0, "one that failed is not folded away among the ones that worked");
  assert.equal(broken.of("bad").length, 1);
});

test("a step whose approval lapsed is said as that, in its place, and is not folded among the steps that only look", () => {
  const { context } = page();
  const ended = (step: { toolUseId?: string }) => step.toolUseId === "r3" ? { head: "read_file", text: "approval expired: read the ledger" } : null;
  const fold = (context.stepsFold as (...args: unknown[]) => Node)([look(1), look(2), look(3), look(4), look(5)], AT(0), AT(9), "k", ended);
  assert.equal(fold.of("fold-group").length, 0, "the run of looking is broken where one never ran");
  assert.match(fold.children[1]!.children[2]!.text(), /read_file \|  approval expired: read the ledger/);
  assert.equal(fold.children[1]!.children[2]!.of("step").length, 0, "nothing to open: it did not run");
});

test("a step says when, and opens on the whole of what it was given and what came back; one with nothing more to show is a plain line", () => {
  const { context } = page();
  const line = (step: unknown) => (context.stepLine as (step: unknown, key: string) => Node)(step, "k:1");
  const long = "line of output\n".repeat(400);
  const ran = line({ name: "bash", phrase: { en: "running a command" }, detail: "npm test", result: long, at: AT(5) });
  const box = ran.children[0]!;
  assert.equal(box.tag, "details");
  assert.equal(box.dataset.foldKey, "k:1", "what a person opened stays open across redraws");
  assert.match(box.children[0]!.text(), /running a command \|  npm test \| 09:00/);
  assert.equal(box.of("step-full")[0]!.textContent, long, "all of it, not the first 160 characters");
  const huge = line({ name: "bash", detail: "cat big", result: "x".repeat(30000) }).of("step-full")[0]!.textContent;
  assert.ok(huge.length < 20100 && huge.endsWith("stepCut"), "what a page cannot hold is cut, and says where the rest is");

  const plain = line({ name: "list_dir", detail: "/w", at: AT(7) });
  assert.equal(plain.of("step").length, 0, "nothing behind it: nothing to open");
  assert.match(plain.text(), /09:00/);
  const read = line({ name: "read_file", detail: "/w/" + "deep/".repeat(60) + "notes.md" });
  assert.equal(read.all().find(node => node.tag === "code")!.textContent, "/w/" + "deep/".repeat(60) + "notes.md", "a file that was read is named whole, however long its path");
  const wordy = line({ name: "bash", detail: "echo " + "word ".repeat(80) });
  assert.match(wordy.of("step-full")[0]!.textContent, /^echo (word ){80}$/, "a long command is whole inside");
});

test("what was committed to memory and what was delivered are lines of their own, each at its time", () => {
  const rows = [
    { id: "t1", assigneeId: "ada", deliverables: [{ id: "d1", name: "report.md", size: 3200, at: AT(30) }, { id: "d2", name: "data.csv", size: 12, at: AT(90) }] },
    { id: "t2", assigneeId: "ada", conversation: "routine/other", deliverables: [{ id: "d1", name: "elsewhere.md", size: 1, at: AT(10) }] },
    { id: "t3", assigneeId: "mia", deliverables: [{ id: "d1", name: "not-hers.md", size: 1, at: AT(20) }] },
  ];
  const { run, opened, context } = page(rows, conversation => conversation === undefined);
  assert.equal(run(`stepStands({ name: "RememberFact" })`), true);
  assert.equal(run(`stepStands({ name: "RememberFact", isError: true })`), false, "a failed attempt is a step that went wrong, not a thing remembered");
  assert.equal(run(`stepStands({ name: "bash" })`), false);
  assert.match((context.rememberedRow as (tool: unknown) => Node)({ name: "RememberFact", detail: "The export uses UTC." }).text(), /remembered\(The export uses UTC\.\)/);

  const made = run<{ before(entry: unknown): Node[]; rest(): Node[] }>("deliveredAmong()");
  assert.deepEqual(made.before({ at: AT(5) }).length, 0);
  const first = made.before({ at: AT(60) });
  assert.deepEqual(Array.from(first, node => node.dataset.delivered), ["t1/d1"], "before what was said after it; another conversation's and another agent's are not this page's");
  assert.match(first[0]!.text(), /delivered\(report\.md\|3200 B\)/);
  first[0]!.clicks[0]!();
  assert.deepEqual(opened, ["t1"], "it opens that delivery beside the page");
  assert.deepEqual(Array.from(made.rest(), node => node.dataset.delivered), ["t1/d2"]);
  assert.equal(made.rest().length, 0, "each once");
});
