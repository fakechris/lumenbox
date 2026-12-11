/**
 * A consent answered leaves "Needs you" in the same draw its card leaves (INV-2749), drawn by the page's own scripts outside a
 * browser with every read held, so the order is the one a slow machine produced: the gate's list answers before the page's
 * debounced re-read of what needs the person, and a re-read begun before the answer returns after it. The 0.4.22 release walk
 * saw the refused line written under "Needs you · 1"; a person saw the same for as long as the agent's reply kept pushing the
 * re-read back.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { NEXT_CARDS_JS } from "./next-cards-ui.ts";
import { NEXT_VIEWS_JS } from "./next-views-ui.ts";
import { NEXT_STORE_JS } from "./next-store-ui.ts";

type Held = { promise: Promise<unknown>; resolve: (value: unknown) => void };
const held = (): Held => { let resolve!: (value: unknown) => void; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(resolve => setImmediate(resolve));

function page() {
  const reads: Record<string, Held[]> = {}, draws: { cards: string[]; needs: string[] }[] = [];
  const read = (path: string) => { const one = held(); reads[path] = [...(reads[path] ?? []), one]; return one.promise; };
  const globals: Record<string, unknown> = {
    Promise, JSON, Date, Object, Array, setTimeout: () => 0, clearTimeout: () => {},
    chat: { agentId: "ada" }, settings: {}, boxes: {}, member: {}, panel: {}, localAvailable: () => false, loadThread: () => {}, failed: (error: Error) => { throw error; },
    getJson: (path: string) => read(path.split("?")[0]!),
  };
  const context = vm.createContext(globals);
  vm.runInContext(`${NEXT_STORE_JS}\n${NEXT_VIEWS_JS}\n${NEXT_CARDS_JS}`, context); // the lists' reads take their tokens from the page's store (INV-2853)
  // What a person sees, taken at every draw: the cards in the conversation and what "Needs you" counts.
  globals.render = () => {
    const state = vm.runInContext("({ cards: cards.approvals.map(function (row) { return row.id; }), needs: next.mine.map(function (item) { return item.ref; }) })", context) as { cards: string[]; needs: string[] };
    draws.push(JSON.parse(JSON.stringify(state)));
  };
  const answer = (path: string, value: unknown) => { const one = reads[path]?.shift(); assert.ok(one, `nothing read ${path}`); one.resolve(value); };
  const refreshAnswers = (attention: unknown) => {
    answer("/api/state", { agents: [{ id: "ada", name: "Ada" }] }); answer("/api/attention", attention); answer("/api/tasks/list", { tasks: [] });
    answer("/api/boxes", { boxes: [] }); answer("/api/setup", {}); answer("/api/personal-boxes/panel", {});
  };
  // The three card lists are one read since INV-2853 (`GET /api/cards`); a gate list that failed to read is an answer with no lists.
  const cardsAnswer = (got: { pending?: unknown[] }) => answer("/api/cards", Array.isArray(got.pending) ? { approvals: got.pending, secrets: [], handovers: [] } : {});
  return { context, draws, refreshAnswers, cardsAnswer, run: (code: string) => vm.runInContext(code, context) };
}

const consent = { id: "c2-uuid", agentId: "ada", description: "CreateAgent OpsTwo" };
const waiting = { mine: [{ kind: "approval", ref: consent.id, title: "Allow or refuse: Ada wants to create OpsTwo" }], unread: [] };

test("INV-2749: a refused consent leaves Needs you in the draw its card leaves, and a re-read begun before the answer does not bring it back", async () => {
  const p = page();
  // The consent is waiting: its card and "Needs you · 1".
  p.run("refresh()"); p.refreshAnswers(waiting); await settle();
  p.run("loadCards()"); p.cardsAnswer({ pending: [consent] }); await settle();
  assert.deepEqual(p.draws.at(-1), { cards: [consent.id], needs: [consent.id] });
  const shown = p.draws.length - 1;
  // A re-read of what needs the person starts (the agent's turn moved) and its answer is taken before the refusal...
  p.run("refresh()");
  // ...the person refuses; approval_settled reads the gate's list again, which answers first.
  p.run("loadCards(true)"); p.cardsAnswer({ pending: [] }); await settle();
  assert.deepEqual(p.draws.at(-1), { cards: [], needs: [] }, "the card left but Needs you still counted it");
  // The re-read begun before the refusal lands last: it does not put the answered consent back.
  p.refreshAnswers(waiting); await settle();
  assert.deepEqual(p.draws.at(-1), { cards: [], needs: [] }, "a stale re-read brought the answered consent back to Needs you");
  assert.ok(p.draws.slice(shown).every(draw => draw.cards.length > 0 || draw.needs.length === 0), `a draw counted a consent whose card had gone: ${JSON.stringify(p.draws)}`);
});

test("INV-2749: a gate list that failed to read answers nothing — Needs you keeps what waits", async () => {
  const p = page();
  p.run("refresh()"); p.refreshAnswers(waiting); await settle();
  p.run("loadCards()"); p.cardsAnswer({ pending: [consent] }); await settle();
  // /api/policy refused: the page's read turns it into {}, which is no list at all.
  p.run("loadCards(true)"); p.cardsAnswer({}); await settle();
  assert.deepEqual(p.run("next.mine.map(function (item) { return item.ref; })"), [consent.id]);
  p.run("refresh()"); p.refreshAnswers(waiting); await settle();
  assert.deepEqual(p.run("next.mine.map(function (item) { return item.ref; })"), [consent.id], "a consent never answered was hidden for good");
});
