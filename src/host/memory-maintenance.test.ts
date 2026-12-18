/**
 * The memory maintenance pass (INV-781): the model proposes, the code verifies, the code
 * applies — and the code is what these tests hold to account. The model is scripted;
 * every case is about what the verify step lets through and what apply writes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryView, versionOf } from "./memory-admin.ts";
import {
  buildMaintenancePrompt,
  describeMaintenanceSource,
  parseMaintenanceProposals,
  recordsOfPlan,
  snapshotForMaintenance,
  verifyMaintenanceProposals,
  type MaintenanceProposal,
} from "./memory-maintenance.ts";
import { dedupe, recall, type MemoryRecord } from "./memory.ts";
import { Rememberer } from "./remember.ts";

const NOW = new Date("2026-09-26T12:00:00.000Z");
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY).toISOString();
const fact = (text: string, daysAgo = 1, extra: Partial<MemoryRecord> = {}): MemoryRecord => ({ at: at(daysAgo), kind: "fact", text, ...extra });

function idOf(records: readonly MemoryRecord[], text: string) {
  const candidate = snapshotForMaintenance(records).find(entry => entry.text === text);
  assert.ok(candidate, `snapshot has ${text}`);
  return { id: candidate.id, version: candidate.version };
}

function proposal(records: readonly MemoryRecord[], op: MaintenanceProposal["op"], texts: string[], rest: Partial<MaintenanceProposal> = {}): MaintenanceProposal {
  const refs = texts.map(text => idOf(records, text));
  return { op, ids: refs.map(ref => ref.id), versions: refs.map(ref => ref.version), reason: "test", ...rest };
}

test("duplicates are merged into one wording that keeps every source, and the sources are retracted, not deleted", () => {
  const records = [
    fact("the deployment region is eu-west-1", 30, { from: ["main@2026-08-01T10:00"] }),
    fact("deployment region: eu-west-1 (confirmed)", 20, { from: ["main@2026-08-10T10:00"] }),
    fact("Chris signs off every release", 5),
  ];
  const merge = proposal(records, "merge", ["the deployment region is eu-west-1", "deployment region: eu-west-1 (confirmed)"], { text: "the deployment region is eu-west-1 • deployment region: eu-west-1 (confirmed)" });
  const plan = verifyMaintenanceProposals([merge], snapshotForMaintenance(records), records, { now: NOW });
  assert.equal(plan.dropped.length, 0, JSON.stringify(plan.dropped));
  assert.equal(plan.changes.length, 1);
  const written = recordsOfPlan(plan);
  assert.equal(written.length, 3, "two retractions and one replacement");
  assert.deepEqual(written.slice(0, 2).map(record => record.kind), ["retraction", "retraction"]);
  const replacement = written[2]!;
  assert.equal(replacement.kind, "fact");
  assert.deepEqual(replacement.from, ["main@2026-08-01T10:00", "main@2026-08-10T10:00"], "provenance is the union of the sources");

  // The file afterwards: originals still there, the view shows them superseded by the new version.
  const after = [...records, ...written];
  const view = memoryView(after);
  const superseded = view.filter(entry => entry.status === "retracted");
  assert.equal(superseded.length, 2);
  for (const entry of superseded) assert.equal(entry.retractedBy, `superseded by ${versionOf(replacement)} (merged)`);
  const live = dedupe(after).map(record => record.text);
  assert.deepEqual(live.sort(), ["Chris signs off every release", "the deployment region is eu-west-1 • deployment region: eu-west-1 (confirmed)"]);
});

test("high word coverage never permits dropping a qualifier or changing a scope", () => {
  for (const [first, other] of [
    ["never deploy the billing service on Friday", "deploy the billing service on Friday"],
    ["绝不在周五部署生产环境", "在周五部署生产环境"],
    ["deploy after signoff from finance only", "deploy after signoff from finance"],
  ] as const) {
    for (const distinct of [true, false]) {
      const records = [fact(first, 3), fact(other, 1, distinct ? { policyGeneration: "later" } : {})];
      const text = distinct ? first + " • " + other : other;
      const merge = proposal(records, "merge", [first, other], { text });
      const plan = verifyMaintenanceProposals([merge], snapshotForMaintenance(records), records, { now: NOW });
      assert.deepEqual(recordsOfPlan(plan), []);
    }
  }
});

test("a merge that adds a name or a number, or drops a source's detail, is refused with the reason", () => {
  const records = [fact("Mia owns the billing service", 10), fact("Mia owns the billing service, confirmed", 9)];
  const snapshot = snapshotForMaintenance(records);
  const sources = ["Mia owns the billing service", "Mia owns the billing service, confirmed"];
  const invented = verifyMaintenanceProposals([proposal(records, "merge", sources, { text: "Mia and Enzo own the billing service" })], snapshot, records, { now: NOW });
  assert.equal(invented.changes.length, 0);
  assert.match(invented.dropped[0]!.why, /verbatim/);
  const numbered = verifyMaintenanceProposals([proposal(records, "merge", sources, { text: "Mia owns the billing service since 2024" })], snapshot, records, { now: NOW });
  assert.match(numbered.dropped[0]!.why, /verbatim/);
  const thin = verifyMaintenanceProposals([proposal(records, "merge", sources, { text: "Mia owns it" })], snapshot, records, { now: NOW });
  assert.match(thin.dropped[0]!.why, /verbatim/);
});

test("dates in content cannot retract or rewrite a record, including a genuine historical deadline", () => {
  for (const text of [
    "No deploys without signoff since 2026-09-10", "上周开始禁止转账", "the demo is tomorrow",
    "the design review is on 2026-09-10", "review this Tuesday", "禁止在本周二发布", "next Tuesday", "下周二",
  ]) {
    const records = [fact(text, 30)];
    const snapshot = snapshotForMaintenance(records);
    for (const date of ["2026-09-10", "2026-08-28", "2026-12-15"]) {
      const plan = verifyMaintenanceProposals([
        proposal(records, "retire", [text], { expiredOn: date }),
        proposal(records, "rewrite", [text], { text: text.replace("tomorrow", date) }),
      ], snapshot, records, { now: NOW });
      assert.equal(plan.dropped.length, 2);
      assert.deepEqual(recordsOfPlan(plan), []);
    }
  }
});

test("legacy retirement records remain visible in history and inactive in recall", () => {
  const original = fact("the design review is on 2026-09-10", 30);
  const after = [original, fact(original.text, 2, { kind: "retraction", source: "maintenance:expired:2026-09-10" })];
  assert.equal(memoryView(after)[0]?.retractedBy, "retired: expired on 2026-09-10");
  assert.deepEqual(recall(after, 4000, NOW.getTime()).records, []);
});

test("a version conflict — the line moved after the snapshot — is dropped and says so", () => {
  const records = [fact("work happens on the develop branch", 5), fact("work happens on the develop branch, confirmed", 4)];
  const snapshot = snapshotForMaintenance(records);
  const merge = proposal(records, "merge", ["work happens on the develop branch", "work happens on the develop branch, confirmed"], { text: "work happens on the develop branch" });
  // Between snapshot and apply, somebody re-recorded the first line: it is a new version now.
  const moved = [...records, fact("work happens on the develop branch", 0)];
  const plan = verifyMaintenanceProposals([merge], snapshot, moved, { now: NOW });
  assert.equal(plan.changes.length, 0);
  assert.match(plan.dropped[0]!.why, /version conflict/);
  const wrongVersion = verifyMaintenanceProposals([{ ...merge, versions: ["000000000000", merge.versions[1]!] }], snapshot, records, { now: NOW });
  assert.match(wrongVersion.dropped[0]!.why, /does not match the snapshot/);
  const unknown = verifyMaintenanceProposals([{ ...merge, ids: ["m99", merge.ids[1]!] }], snapshot, records, { now: NOW });
  assert.match(unknown.dropped[0]!.why, /no such id m99/);
});

test("the per-pass cap holds and the same line cannot be changed twice in one pass", () => {
  const records = Array.from({ length: 8 }, (_, i) => fact("meeting number " + i, 30 - i));
  const snapshot = snapshotForMaintenance(records);
  const merge = (i: number) => {
    const texts = records.slice(i * 2, i * 2 + 2).map(row => row.text);
    return proposal(records, "merge", texts, { text: texts.join(" • ") });
  };
  const capped = verifyMaintenanceProposals([0, 1, 2, 3].map(merge), snapshot, records, { now: NOW, maxChanges: 2 });
  assert.equal(capped.changes.length, 2);
  assert.equal(capped.dropped.length, 2);
  assert.match(capped.dropped[0]!.why, /per-pass cap of 2/);
  const twice = verifyMaintenanceProposals([merge(0), merge(0)], snapshot, records, { now: NOW });
  assert.equal(twice.changes.length, 1);
  assert.match(twice.dropped[0]!.why, /already changed/);
});

test("the reply is read leniently and every unreadable proposal is dropped with a reason", () => {
  const parsed = parseMaintenanceProposals('Here you go:\n[{"op":"retire","ids":"m1","version":"abc","expiredOn":"2026-09-01","reason":"past"},{"op":"delete","ids":["m2"]},{"op":"merge"}]');
  assert.equal(parsed.proposals.length, 1);
  assert.deepEqual(parsed.proposals[0]!.ids, ["m1"]);
  assert.deepEqual(parsed.proposals[0]!.versions, ["abc"]);
  assert.equal(parsed.dropped.length, 2);
  assert.equal(parseMaintenanceProposals("[]").proposals.length, 0);
  assert.equal(parseMaintenanceProposals("I would rather not.").dropped[0]!.why, "reply was not a JSON list");
  assert.equal(describeMaintenanceSource("web:chris"), undefined);
});

test("the snapshot is bounded, most-duplicated first, and the prompt carries id, version, kind, date and text", () => {
  const records = [
    fact("the user prefers tabs", 300),
    fact("the user prefers short answers", 2),
    fact("the user prefers short answers, always", 2),
    fact("the user prefers short answers, confirmed", 1),
  ];
  const snapshot = snapshotForMaintenance(records, 3);
  assert.equal(snapshot.length, 3);
  assert.ok(snapshot.every(entry => entry.text.includes("short answers")), "the duplicate cluster comes first; the lone old fact is past the bound");
  assert.deepEqual(snapshot.map(entry => entry.id), ["m1", "m2", "m3"]);
  const prompt = buildMaintenancePrompt(snapshot, NOW);
  assert.match(prompt, /Today is 2026-09-26/);
  assert.ok(prompt.includes(`"version":"${snapshot[0]!.version}"`));
  assert.match(prompt, /"kind":"fact"/);
  assert.match(prompt, /propose nothing/);
});

// ── through the Rememberer ────────────────────────────────────────────────────────────

function harness(records: MemoryRecord[], reply: (prompt: string) => string) {
  const appended: MemoryRecord[] = [];
  const prompts: string[] = [];
  const logs: string[] = [];
  const registry = {
    contextWriteGuard: () => () => true,
    readMemoryRecords: () => [...records, ...appended],
    appendMemoryRecords: (_id: string, batch: MemoryRecord[]) => {
      appended.push(...batch);
    },
    tryGet: () => undefined,
  } as never;
  const client = {
    messages: {
      create: async (request: { messages: { content: string }[]; max_tokens: number }) => {
        const prompt = request.messages[0]!.content;
        prompts.push(prompt);
        return { content: [{ type: "text", text: reply(prompt) }], usage: { input_tokens: 1, output_tokens: 1 } };
      },
    },
  } as never;
  const rememberer = new Rememberer({ registry, client, provider: { label: "stub", model: "stub", maxTokens: 4096 } as never, log: line => logs.push(line) });
  return { rememberer, appended, prompts, logs };
}

const isMaintenance = (prompt: string) => prompt.includes("--- memories ---");

function scriptedMerge(prompt: string): string {
  const lines = prompt.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line) as { id: string; version: string; text: string });
  const pair = lines.filter(line => line.text.includes("develop"));
  return JSON.stringify([{ op: "merge", ids: pair.map(line => line.id), versions: pair.map(line => line.version), text: pair.map(line => line.text).join(" • "), reason: "same fact twice" }]);
}

test("dry run: the pass proposes, verifies, logs what it would do, and writes nothing", async () => {
  const records = [fact("work happens on the develop branch", 5), fact("work happens on the develop branch, not main", 4)];
  const { rememberer, appended, logs } = harness(records, scriptedMerge);
  const plan = await rememberer.maintain("ada", { dryRun: true, now: NOW });
  assert.equal(plan?.changes.length, 1);
  assert.deepEqual(appended, [], "nothing written");
  assert.ok(logs.some(line => /dry run: would apply 1 change\(s\) \(merge\) as 3 record\(s\); nothing written/.test(line)), logs.join("\n"));
});

test("a real pass writes the retractions and the replacement in one append, and logs what was dropped", async () => {
  const records = [fact("work happens on the develop branch", 5), fact("work happens on the develop branch, not main", 4), fact("the user prefers tabs", 9)];
  const { rememberer, appended, logs } = harness(records, prompt => {
    const good = JSON.parse(scriptedMerge(prompt)) as unknown[];
    return JSON.stringify([...good, { op: "retire", ids: ["m77"], versions: ["nope"], expiredOn: "2026-01-01", reason: "gone" }]);
  });
  await rememberer.maintain("ada", { dryRun: false, now: NOW });
  assert.equal(appended.length, 3);
  assert.deepEqual(appended.map(record => record.kind), ["retraction", "retraction", "fact"]);
  assert.ok(logs.some(line => line === "maintenance dropped retire of m77: no such id m77"), logs.join("\n"));
  assert.ok(logs.some(line => /maintenance applied 1 change\(s\) \(merge\)/.test(line)), logs.join("\n"));
  const view = memoryView([...records, ...appended]);
  assert.equal(view.filter(entry => entry.status === "live").length, 2);
});

test("the pass runs on the condense cadence: after MAINTAIN_EVERY episodes, on the agent's write chain", async () => {
  // EXTRACT_EVERY 3 × EPISODE_EVERY 4 × MAINTAIN_EVERY 2 = 24 exchanges to one pass.
  const records = [fact("work happens on the develop branch", 5), fact("the user prefers tabs", 9)];
  const { rememberer, prompts, appended } = harness(records, prompt => (isMaintenance(prompt) ? "[]" : "NOTHING"));
  for (let i = 0; i < 24; i++) await rememberer.record({ agentId: "ada", text: `exchange ${i}` });
  await rememberer.settle("ada");
  assert.equal(prompts.filter(isMaintenance).length, 1, "one maintenance pass after two episodes");
  assert.equal(appended.length, 0, "an empty proposal list writes nothing");
  for (let i = 0; i < 12; i++) await rememberer.record({ agentId: "ada", text: `more ${i}` });
  await rememberer.settle("ada");
  assert.equal(prompts.filter(isMaintenance).length, 1, "one more episode is below the cadence");
});

for (const text of ["never deploy on Friday", "周五禁止部署", "星期五禁止部署"]) {
  test(`INV-946: a bare weekday cannot retire or rewrite a standing constraint: ${text}`, () => {
    const records = [fact(text, 0, { at: "2026-09-23T12:00:00Z" })];
    const retire = proposal(records, "retire", [text], { expiredOn: "2026-09-25" });
    const plan = verifyMaintenanceProposals([retire], snapshotForMaintenance(records), records, { now: NOW });
    assert.equal(plan.changes.length, 0);
    assert.equal(plan.dropped.length, 1);
    assert.deepEqual(dedupe([...records, ...recordsOfPlan(plan)]).map(record => record.text), [text]);
    const rewrite = proposal(records, "rewrite", [text], { text: text.replace(/Friday|星期五|周五/, "2026-09-25") });
    assert.equal(verifyMaintenanceProposals([rewrite], snapshotForMaintenance(records), records, { now: NOW }).changes.length, 0);
  });
}
