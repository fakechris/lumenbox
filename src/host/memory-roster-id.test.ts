/**
 * A member's memory is read and kept by their roster id (INV-3378). Box membership is recorded by roster id (`ada`), so a
 * turn that checked it with the sign-in (`web:ada`, a door's `feishu:ou_ada`) hid the member's own box memory, and their
 * person record, an organisation item's owner and a usage row were kept under whichever door they came from. The same
 * member signed in on the web or from a chat now reads one memory, kept under the roster id. A record kept earlier under a
 * sign-in is read by nobody through that sign-in: a sign-in can be re-bound to another person, and today's roster is no
 * evidence of whose the record was. Invented ids only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentRegistry } from "../agents/registry.ts";
import { TestBus } from "../agents/testing/bus.ts";
import { fixturePrompt } from "../testing/admission.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
import { OrgKnowledge, orgItemId, type OrgKnowledgeItem } from "./org-knowledge.ts";
import { Orchestrator } from "./orchestrator.ts";
import { resolveProvider } from "./provider.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { dispatchTool } from "./tools.ts";
import { readSiteLearnings, noteSiteLearning } from "./site-learnings.ts";
import { personOf, resumeRefusal, turnCaller } from "./turn-principal.ts";
import { resumeSelection, StepLedger, TurnLedger } from "./resume.ts";
import { canShareTurn, type InboundMessage } from "../agents/admitted-message.ts";
import { UsageLog } from "./usage.ts";
import { toldBy } from "./testing/told.ts";

useTempDirCleanup();

/** The roster: Ada signs in on the web and from a chat door; Bo only on the web. */
const roster = (id: string): string | undefined => ({ "web:ada": "ada", "feishu:ou_ada": "ada", ada: "ada", "web:bo": "bo", bo: "bo" })[id];

test("in a whole turn, Ada signed in on the web and from a chat reads the same box memory and person record, billed to one person", async () => {
  const dir = tempDir("agentbox-memory-roster-");
  const saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const helper = registry.create({ name: "Helper" });
    registry.updateBox(registry.boxOf(helper.id).id, { members: ["ada"] }); // membership by roster id
    registry.appendSharedMemory(helper.id, [{ at: "2026-12-02T00:00:00.000Z", kind: "fact", text: "The weekly-report goes out on Fridays", source: "test" }]);
    const systems: string[] = [];
    const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const client = fakeModel(({ params }) => {
      systems.push(toldBy(params));
      return { id: "m", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", stop_sequence: null, usage,
        content: [{ type: "text", text: "ok", citations: null }] } as unknown as Anthropic.Message;
    });
    const orchestrator = new Orchestrator({ registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, client, inbox: null, turns: null, signedInAs: id => roster(id) ?? id });
    orchestrator.people.add("ada", { field: "habits", text: "Works mornings", source: "person" });

    for (const signIn of ["web:ada", "feishu:ou_ada"]) {
      await orchestrator.prompt(helper.id, `When does the weekly-report go out? (${signIn})`, { userId: signIn }, fixturePrompt({ userId: signIn }, {}));
      const system = systems.at(-1) ?? "";
      assert.match(system, /The weekly-report goes out on Fridays/, `${signIn}: her own box's memory`);
      assert.match(system, /Works mornings/, `${signIn}: her person record`);
    }
    // Both turns are billed to one person.
    assert.deepEqual(orchestrator.usage.byPrincipalSince(0).filter(group => group.principal !== "").map(group => group.principal), ["ada"]);
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});

test("Recall, site notes and RememberFact read box memory by roster id from either door, and Remember's about is the roster id", async () => {
  const dir = tempDir("agentbox-memory-roster-");
  const registry = new AgentRegistry(join(dir, "agents"));
  const helper = registry.create({ name: "Helper" });
  registry.updateBox(registry.boxOf(helper.id).id, { members: ["ada"] });
  registry.appendSharedMemory(helper.id, [{ at: "2026-12-02T00:00:00.000Z", kind: "fact", text: "The weekly-report goes out on Fridays", source: "test" }]);
  const bus = new TestBus(registry, async () => {});
  const context = (signIn: string) => ({ agent: helper, registry, bus, box: undefined as never, caller: turnCaller(signIn, undefined, roster(signIn)) }) as unknown as Parameters<typeof dispatchTool>[2];

  for (const signIn of ["web:ada", "feishu:ou_ada"]) {
    const recalled = await dispatchTool("Recall", { search: "weekly-report" }, context(signIn));
    assert.match(recalled.text, /goes out on Fridays/, `${signIn}: Recall reads her box's memory`);
  }
  const bo = await dispatchTool("Recall", { search: "weekly-report" }, context("web:bo"));
  assert.doesNotMatch(bo.text, /goes out on Fridays/, "a non-member still does not");

  const learnings = { learningsDir: join(dir, "learnings"), agent: helper, registry };
  noteSiteLearning("reports.example.com", { at: new Date("2026-12-02T00:00:00.000Z"), worked: true, text: "the export button is under Share" }, { ...learnings, caller: turnCaller("web:ada", undefined, roster("web:ada")) });
  for (const signIn of ["web:ada", "feishu:ou_ada"]) {
    assert.match(readSiteLearnings("reports.example.com", { ...learnings, caller: turnCaller(signIn, undefined, roster(signIn)) }).box.join("\n"), /export button/, `${signIn}: her box's site notes`);
  }
  assert.deepEqual(readSiteLearnings("reports.example.com", { ...learnings, caller: turnCaller("web:bo", undefined, roster("web:bo")) }).box, []);

  const kept = await dispatchTool("RememberFact", { fact: "Ada keeps the weekly-report short" }, context("web:ada"));
  assert.ok(!kept.isError, kept.text);
  assert.equal(registry.readMemoryRecords(helper.id).find(record => record.text === "Ada keeps the weekly-report short")?.about, "ada");
  const again = await dispatchTool("RememberFact", { fact: "The weekly-report goes out on Fridays" }, context("feishu:ou_ada"));
  assert.match(again.text, /already remembered/, "Remember sees her box's memory from the chat door too");
});

test("an organisation item's owner is the roster id of whoever promoted it, and only that id owns it", async () => {
  const dir = tempDir("agentbox-memory-roster-");
  const registry = new AgentRegistry(join(dir, "agents"));
  const helper = registry.create({ name: "Helper" });
  registry.updateBox(registry.boxOf(helper.id).id, { members: ["ada", "bo"] });
  const ledger = new OrgKnowledge(join(dir, "org.jsonl"), { mode: () => "organisation", boxes: () => registry });
  ledger.isAdmin = principalId => principalId === undefined;
  const told: string[] = [];
  ledger.notify = owner => told.push(owner);
  const bus = new TestBus(registry, async () => {});
  const policy = { check: () => ({ allow: true }) } as never;
  const as = (signIn: string) => ({ agent: helper, registry, bus, box: undefined as never, orgKnowledge: ledger, policy, caller: turnCaller(signIn, undefined, roster(signIn)) }) as never;

  // Promote from her chat door: her box's memory is hers to point at, and the owner is her roster id.
  registry.appendSharedMemory(helper.id, [{ at: "2026-12-02T00:00:00.000Z", kind: "fact", text: "Standups are at nine", source: "test" }]);
  const promoted = await dispatchTool("Promote", { memory: "Standups are at nine", scope: "org", evidence: ["doc:docs/98"] }, as("feishu:ou_ada"));
  assert.ok(!promoted.isError, promoted.text);
  const line = ledger.lines().at(-1)!;
  assert.equal(line.owner, "ada");
  const item = ledger.append({ ...line, held: undefined, verifiedBy: "admin", verifiedAt: "2026-12-03T00:00:00.000Z" } as OrgKnowledgeItem);

  assert.match((await dispatchTool("CorrectOrgKnowledge", { action: "retract", id: orgItemId(item), reason: "no" }, as("web:bo"))).text, /refused — Only/, "not Bo's");
  await dispatchTool("CorrectOrgKnowledge", { action: "unverify", id: orgItemId(item), reason: "checking" }, as("web:ada"));
  assert.deepEqual(told, [], "her own doubt, from the web, is not news to her");
  assert.match((await dispatchTool("CorrectOrgKnowledge", { action: "retract", id: orgItemId(item), reason: "moved" }, as("feishu:ou_ada"))).text, /Outcome: ok/, "hers from either door");
});

test("a sign-in re-bound to another person takes nothing of the first one's with it: person lines, org items and spend kept under it stay unattributed", async () => {
  const dir = tempDir("agentbox-memory-roster-");
  const saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const helper = registry.create({ name: "Helper" });
    // The sign-in `web:ada` now belongs to Bo; Ada keeps her chat door. The host's stores are the Orchestrator's own.
    const rebound = (id: string): string | undefined => ({ "web:ada": "bo", "feishu:ou_ada": "ada", ada: "ada", bo: "bo" })[id];
    const orchestrator = new Orchestrator({ registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, inbox: null, turns: null, signedInAs: id => rebound(id) ?? id });
    const { people, orgKnowledge: ledger, usage } = orchestrator;
    ledger.mode = () => "organisation";
    ledger.isAdmin = principalId => principalId === undefined;
    // Kept under `web:ada` while Ada held it, with nothing recording that it was hers.
    people.add("web:ada", { field: "preferences", text: "Prefers short answers", source: "person" });
    const old = ledger.append({ at: "2026-12-01T00:00:00.000Z", kind: "fact", text: "Invoices close on the 25th", scope: "org", surface: "recall", owner: "web:ada",
      evidence: ["doc:docs/98"], verifiedBy: "admin", verifiedAt: "2026-12-02T00:00:00.000Z" });
    usage.record({ kind: "turn", agentId: helper.id, agentName: "Helper", provider: "Fake", model: "fake", inputTokens: 0, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, principal: "web:ada" } as never);
    const oldLine = people.live("web:ada")[0]!.id;

    const bus = new TestBus(registry, async () => {});
    for (const signIn of ["web:ada", "feishu:ou_ada"]) {
      const caller = turnCaller(signIn, undefined, rebound(signIn));
      const person = personOf(caller)!;
      assert.equal(orchestrator.renderPerson(person), undefined, `${signIn} (${person}): no person line nobody can prove is theirs`);
      assert.equal(people.retract(person, oldLine, person), false);
      assert.equal(usage.spentSincePrincipal(0, person), 0, `${signIn} (${person}): no spend billed to the sign-in`);
      const retract = await dispatchTool("CorrectOrgKnowledge", { action: "retract", id: orgItemId(old), reason: "mine" },
        { agent: helper, registry, bus, box: undefined as never, orgKnowledge: ledger, policy: { check: () => ({ allow: true }) }, caller } as never);
      assert.match(retract.text, /refused — Only/, `${signIn} (${person}): not the owner of an item kept under the sign-in`);
    }
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});

test("who a turn is for is fixed when its message is admitted: a sign-in re-bound mid-turn moves neither its notes nor its bills", async () => {
  const dir = tempDir("agentbox-memory-roster-");
  const saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const helper = registry.create({ name: "Helper" });
    // `web:ada` is Ada's when she sends, and Bo's from the moment the model is first called.
    let rebound = false;
    const roster = (id: string): string | undefined => (rebound ? { "web:ada": "bo", ada: "ada", bo: "bo" } : { "web:ada": "ada", ada: "ada", bo: "bo" } as Record<string, string>)[id];
    const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const text = (said: string) => ({ id: "m", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", stop_sequence: null, usage,
      content: [{ type: "text", text: said, citations: null }] }) as unknown as Anthropic.Message;
    let orchestrator: Orchestrator | undefined;
    const client = fakeModel(async ({ index }) => {
      if (index === 0) {
        rebound = true;
        // A side call made during the turn (memory selection): billed to whoever the turn is for.
        await (orchestrator as unknown as { askCheaply(agent: unknown, prompt: string, kind: string): Promise<unknown> }).askCheaply(helper, "pick one", "select");
      }
      return text("ok");
    }, { create: () => text("[]") });
    orchestrator = new Orchestrator({ registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, client, inbox: null, turns: null, signedInAs: id => roster(id) ?? id });
    // The memory extractor's input: whose exchange it notes, which is also who pays for it and whose record it feeds.
    const noted: (string | undefined)[] = [];
    const rememberer = (orchestrator as unknown as { rememberer: { record(exchange: { principal?: string }): Promise<void> } }).rememberer;
    rememberer.record = async exchange => { noted.push(exchange.principal); };

    await orchestrator.prompt(helper.id, "Draft the weekly-report", { userId: "web:ada" }, fixturePrompt({ userId: "web:ada" }, {}));
    assert.equal(rebound, true, "the sign-in moved while the turn ran");
    assert.deepEqual(noted, ["ada"], "memory owner: the person the turn was admitted for");
    const billed = orchestrator.usage.since(0, Number.MAX_SAFE_INTEGER).filter(row => row.principal !== undefined);
    for (const kind of ["turn", "select"]) assert.ok(billed.some(row => row.kind === kind), `billed: the ${kind}`);
    assert.deepEqual([...new Set(billed.map(row => row.principal))], ["ada"], "usage owner: the same person");
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});

test("two messages on one sign-in, admitted for two people, never share a turn", () => {
  const ada = { id: "m1", fromId: "user", text: "a", receivedAt: "2026-12-22T00:00:00.000Z", principalId: "web:ada", personId: "ada" } as InboundMessage;
  const bo = { ...ada, id: "m2", personId: "bo" } as InboundMessage;
  assert.equal(canShareTurn(bo, ada), false, "the sign-in was re-bound between them");
  assert.equal(canShareTurn({ ...ada, id: "m3" }, ada), true, "the same person's next message still joins");
});

test("a turn left open is resumed after a restart for the person it was admitted for, not the sign-in's new holder; one no longer on the roster is told, not re-attributed", async () => {
  const dir = tempDir("agentbox-memory-roster-");
  const saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const helper = registry.create({ name: "Helper" });
    const turnsPath = join(dir, "turns.jsonl");
    // The run before the restart: Ada's turn on `web:ada` began and never ended.
    new TurnLedger(turnsPath).begin({ recoveryOwner: { kind: "person" }, id: "t-ada", agentId: helper.id, about: "the weekly-report", principalId: "web:ada", personId: "ada" });
    const reloaded = new TurnLedger(turnsPath).interrupted();
    assert.equal(reloaded[0]?.personId, "ada", "the ledger read back from disk keeps who it was for");
    assert.deepEqual(resumeSelection(reloaded[0]!), { principalId: "web:ada", personId: "ada" });

    // After the restart `web:ada` is Bo's.
    let roster: Record<string, string> = { "web:ada": "bo", ada: "ada", bo: "bo" };
    const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const text = (said: string) => ({ id: "m", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", stop_sequence: null, usage,
      content: [{ type: "text", text: said, citations: null }] }) as unknown as Anthropic.Message;
    const host = new Orchestrator({ registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, inbox: null, turns: new TurnLedger(turnsPath),
      steps: new StepLedger(join(dir, "turn-steps.jsonl")), client: fakeModel(() => text("ok"), { create: () => text("[]") }), signedInAs: id => roster[id] ?? id });
    assert.deepEqual(host.resumeInterrupted(), { resumed: 1, abandoned: 0 });
    await host.bus.wake(helper.id);
    await host.settle();
    const billed = host.usage.since(0, Number.MAX_SAFE_INTEGER).filter(row => row.kind === "turn");
    assert.ok(billed.length > 0);
    assert.deepEqual([...new Set(billed.map(row => row.principal))], ["ada"], "the resumed turn is Ada's");

    // Ada has left the roster before the next restart: her open turn stops, with a reason, and is nobody else's.
    new TurnLedger(turnsPath).begin({ recoveryOwner: { kind: "person" }, id: "t-ada-2", agentId: helper.id, about: "the weekly-report", principalId: "web:ada", personId: "ada" });
    roster = { "web:ada": "bo", bo: "bo" };
    const mayDrive = (id: string) => (roster[id] === id ? true : undefined);
    assert.match(resumeRefusal({ resumeOf: { id: "t-ada-2" }, principalId: "web:ada", personId: "ada" }, mayDrive) ?? "", /no longer on the roster/);
    const again = new Orchestrator({ registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, inbox: null, turns: new TurnLedger(turnsPath),
      steps: new StepLedger(join(dir, "turn-steps-2.jsonl")), client: fakeModel(() => text("ok"), { create: () => text("[]") }), signedInAs: id => roster[id] ?? id, mayDrive: (_agent, id) => mayDrive(id) });
    again.resumeInterrupted();
    await again.bus.wake(helper.id);
    await again.settle();
    assert.ok(!again.usage.since(0, Number.MAX_SAFE_INTEGER).some(row => row.kind === "turn" && row.principal === "bo"), "never run as Bo");
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});

test("a turn is resumed only for a person who may still command its agent: on the roster but made a viewer, with no sign-in left, is refused — also when their roster id is their sign-in", async () => {
  const dir = tempDir("agentbox-memory-roster-");
  const saved = process.env.AGENTBOX_HOME;
  process.env.AGENTBOX_HOME = dir;
  try {
    const registry = new AgentRegistry(join(dir, "agents"));
    const helper = registry.create({ name: "Helper" });
    const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const text = (said: string) => ({ id: "m", type: "message", role: "assistant", model: "fake", stop_reason: "end_turn", stop_sequence: null, usage,
      content: [{ type: "text", text: said, citations: null }] }) as unknown as Anthropic.Message;
    // Each case is a restart over one open turn, with the roster as it stands then; `ran` is whether the model was asked.
    const restart = async (name: string, turn: { principalId: string; personId?: string }, mayDrive: (id: string) => boolean | undefined) => {
      const turnsPath = join(dir, `turns-${name}.jsonl`);
      new TurnLedger(turnsPath).begin({ recoveryOwner: { kind: "person" }, id: `t-${name}`, agentId: helper.id, about: "the weekly-report", ...turn });
      const host = new Orchestrator({ registry, provider: { ...resolveProvider("anthropic"), label: "Fake", model: "fake" }, inbox: null, turns: new TurnLedger(turnsPath),
        steps: new StepLedger(join(dir, `steps-${name}.jsonl`)), client: fakeModel(() => text("ok"), { create: () => text("[]") }), signedInAs: id => (id === "web:ada" ? "bo" : id), mayDrive: (_agent, id) => mayDrive(id) });
      const before = host.usage.since(0, Number.MAX_SAFE_INTEGER).filter(row => row.kind === "turn").length;
      assert.equal(host.resumeInterrupted().resumed, 1);
      await host.bus.wake(helper.id);
      await host.settle();
      return host.usage.since(0, Number.MAX_SAFE_INTEGER).filter(row => row.kind === "turn").length > before;
    };
    assert.equal(await restart("driver", { principalId: "web:ada", personId: "ada" }, () => true), true, "still a driver: it goes on");
    assert.equal(await restart("viewer", { principalId: "web:ada", personId: "ada" }, id => id !== "ada"), false, "kept on the roster as a viewer: no model is asked");
    assert.equal(await restart("same-id", { principalId: "web:ada", personId: "web:ada" }, () => false), false, "the same when the roster id is the sign-in");
    assert.equal(await restart("gone", { principalId: "web:ada", personId: "web:ada" }, () => undefined), false, "off the roster");
    assert.equal(await restart("contact", { principalId: "feishu:guest" }, () => undefined), true, "a contact was never a roster person, and is not judged as one");
  } finally {
    if (saved === undefined) delete process.env.AGENTBOX_HOME; else process.env.AGENTBOX_HOME = saved;
  }
});
