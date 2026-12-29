import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import type { ConversationUsage } from "../host/conversation-usage.ts";
import { MESSAGES } from "../i18n/messages.ts";
import { NEXT_USAGE_JS } from "./next-usage-ui.ts";

class Node {
  hidden = false; text: string; kids: Node[] = []; attributes: Record<string, string> = {}; onclick?: () => void;
  constructor(text = "") { this.text = text; }
  get textContent(): string { return [this.text, ...this.kids.map(kid => kid.textContent)].filter(Boolean).join(" "); }
  set textContent(value: string) { this.text = value; }
  appendChild(kid: Node) { this.kids.push(kid); }
  replaceChildren(...kids: Node[]) { this.kids = kids; }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
}

const figures: ConversationUsage = { calls: 40, tokens: 24_591_462, input: 168_431, cacheRead: 24_328_320, output: 94_711,
  cache: { share: 0.99313, of: 38, calls: 40, covered: 0.9988, unknownInput: 29_000, writes: 0 }, uncounted: 0, turns: [{ at: "", share: 0.5 }, { at: "" }] };

function page() {
  const nodes: Record<string, Node> = {}, reads: { url: string; answer: (got: unknown) => void }[] = [], timers: (() => void)[] = [];
  const chat = { agentId: "ada", conversation: "main" }, words = MESSAGES.en as Record<string, string>;
  const scope = vm.createContext({ chat, next: { view: "chat" }, URLSearchParams, Date, chatTarget: () => JSON.stringify([chat.agentId, chat.conversation]),
    $: (id: string) => (nodes[id] ??= new Node()), el: (_tag: string, _cls?: string, text?: string) => new Node(text),
    t: (key: string, data: Record<string, unknown> = {}) => { assert.ok(words[key], key); return words[key]!.replace(/\{(\w+)\}/g, (_, name) => String(data[name])); },
    getJson: (url: string) => new Promise(answer => reads.push({ url, answer })), setTimeout: (run: () => void) => timers.push(run) });
  vm.runInContext(NEXT_USAGE_JS, scope);
  return { chat, nodes, reads, timers, run: scope as unknown as { readUsage(): void; renderUsage(): void; usageEvent(event: object): void; cachePercent(share?: number): string } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("the line says total, hit rate and output, and opens to the parts with what is not known named", async () => {
  const { nodes, reads, run } = page();
  run.readUsage(); reads[0]!.answer(figures); await settle();
  const line = nodes["composer-usage-line"]!, parts = nodes["composer-usage-parts"]!;
  assert.equal(line.textContent, "24.59M tokens · input cache hit 99.31% · output 94.71K");
  assert.equal(parts.hidden, true);
  line.onclick!();
  assert.equal(line.attributes["aria-expanded"], "true");
  assert.match(parts.textContent, /24,591,462.*99\.88% of input tokens \(38 of 40 calls\).*Input with cache unknown 29,000.*24,328,320.*Cache write unknown.*94,711.*50\.00% → unknown/);
  assert.equal(run.cachePercent(0.999999), "99.99%");
  run.readUsage(); reads[1]!.answer({ ...figures, cache: { ...figures.cache, covered: 0.4 } }); await settle();
  assert.match(line.textContent, /cache hit 99\.31% \(known for 40\.00% of input\)/, "a rate for less than the whole says so where it is read");
});

test("another conversation never shows the figures of the one before, whenever its answer comes", async () => {
  const { chat, nodes, reads, run } = page(), box = () => nodes["composer-usage"]!;
  run.readUsage(); reads[0]!.answer(figures); await settle();
  assert.equal(box().hidden, false);
  run.readUsage(); chat.conversation = "topic"; run.renderUsage();
  assert.equal(box().hidden, true);
  reads[1]!.answer(figures); await settle();
  assert.equal(box().hidden, true, "the late answer was about main");
  run.readUsage(); reads[2]!.answer({ ...figures, calls: 0 }); await settle();
  assert.equal(box().hidden, true, "nothing used yet, nothing said");
  run.readUsage(); reads[3]!.answer({ ...figures, calls: 0, incomplete: true }); await settle();
  assert.deepEqual([box().hidden, nodes["composer-usage-line"]!.textContent], [false, "Usage cannot be counted right now"], "a ledger that cannot be read is not a conversation that used nothing");
});

test("the calls of a long turn bring one read between them", () => {
  const { chat, reads, timers, run } = page();
  const call = { type: "usage", agentId: chat.agentId, conversation: chat.conversation };
  run.usageEvent({ ...call, conversation: "topic" }); run.usageEvent({ ...call, agentId: "other" }); run.usageEvent({ ...call, type: "text" });
  assert.equal(timers.length, 0, "only a call of the conversation on screen changes its figures");
  for (let i = 0; i < 5; i++) run.usageEvent(call);
  assert.equal(timers.length, 1);
  timers[0]!(); run.usageEvent(call);
  assert.deepEqual([reads.length, timers.length], [1, 2]);
});
