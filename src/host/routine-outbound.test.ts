/**
 * INV-2960: Declarative host outbound gate for routines (`SendRoutineMessage`),
 * Outbox interception + dedup, hash-bound grant verification, blocked run outcome,
 * and dual-channel suppression of business `deliver` on non-success runs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Scheduler } from "./schedule.ts";
import { OutboxDrafts } from "./outbox-drafts.ts";
import { PolicyGate } from "./policy.ts";
import { RoutineGrantLedger, routineContentHash } from "./routine-grants.ts";
import {
  ROUTINE_OUTBOUND_TOOL,
  computeRoutineContentHash,
  createRoutineOutboundBridge,
  dispatchRoutineOutbound,
  normalizeRoutineOutboundTarget,
} from "./routine-outbound.ts";
import { finishRoutineRun, RoutineResultLedger } from "./routine-resolve.ts";
import { dispatchRoutineOutcome, type RoutineRunMarks, routineRunEnd } from "./routine-outcome.ts";
import type { Skill } from "./skills.ts";
import type { ToolContext } from "./tools.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();

function makeSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    scope: "global",
    helpers: [],
    outbound: [{ action: "send_message", channel: "feishu", target: "oc_customer" }],
    slug: "daily-brief",
    name: "Daily Brief",
    description: "Send daily brief to customer room",
    path: "/skills/daily-brief/SKILL.md",
    deliver: "feishu:oc_customer",
    escalate: "feishu:oc_internal_ops",
    ...overrides,
  };
}

/** A box double over files by absolute path: reads them, and lists a folder from them. */
function boxOver(files: Record<string, string>) {
  return {
    readFile: async (path: string) => {
      if (!(path in files)) throw new Error(`ENOENT: ${path}`);
      return { content: files[path]! };
    },
    listDir: async (path: string) => {
      const names = new Map<string, string>();
      for (const file of Object.keys(files)) {
        if (!file.startsWith(`${path}/`)) continue;
        const [head, ...rest] = file.slice(path.length + 1).split("/");
        names.set(head!, rest.length === 0 ? "file" : "directory");
      }
      return { entries: [...names].map(([name, type]) => ({ name, type })) };
    },
  };
}

function makeHarness(opts: {
  skill?: Skill;
  skillBody?: string;
  extraFiles?: Record<string, string>;
  policyDenyAll?: boolean;
  enforce?: boolean;
  conversation?: string;
}) {
  const root = tempDir("agentbox-routine-outbound-");
  const skill = opts.skill ?? makeSkill();
  let skillBody = opts.skillBody ?? "---\nname: Daily Brief\noutbound: send_message:feishu:oc_customer\ndeliver: feishu:oc_customer\nescalate: feishu:oc_internal_ops\n---\nSummarize today.";
  const files: Record<string, string> = { [skill.path]: skillBody, ...(opts.extraFiles ?? {}) };
  const routineGrants = new RoutineGrantLedger({ path: join(root, "routine-grants.jsonl") });
  const policy = new PolicyGate({
    path: join(root, "policy.jsonl"),
    routineGrants,
    limits: {
      budgetWindowHours: 24,
      wakesPerWindow: 30,
      wakeWindowMinutes: 10,
      approvalRequiredTools: [],
      approvalRequiredCommands: [],
      ...(opts.enforce ? { tierGate: "enforce" as const } : {}),
    },
    spentSince: () => 0,
    ...(opts.policyDenyAll ? { rules: { decide: () => ({ id: "r-deny", effect: "deny", text: "operator locked outbound" }) } as never } : {}),
  });
  const outbox = new OutboxDrafts(join(root, "outbox-drafts.jsonl"));
  const delivered: { chatKey: string; text: string; meta: { incident?: string; slug: string; agentId: string; grantId: string } }[] = [];

  const bridge = createRoutineOutboundBridge({
    skillsFor: async () => ({ boxId: "box-1", skills: [skill] }),
    boxFor: () => boxOver(files) as never,
    ownerOf: () => "user-chris",
    deliver: async (chatKey, text, meta) => {
      delivered.push({ chatKey, text, meta });
      return { delivered: true };
    },
  });

  const active: RoutineRunMarks = { id: "attempt", routineSlug: skill.slug, state: "taken" };
  const context = {
    routineRunId: active.id, routineRunOf: (conversation: string) => conversation === "routine/daily-brief" ? active : undefined,
    agent: { id: "agent-ada", profile: { name: "Ada" } },
    conversation: opts.conversation ?? "routine/daily-brief",
    policy,
    outbox,
    routineOutbound: bridge,
  } as unknown as ToolContext;

  return {
    root,
    skill,
    routineGrants,
    policy,
    outbox,
    delivered,
    context,
    setSkillBody(next: string) {
      skillBody = next;
      files[skill.path] = next;
    },
    currentHash: () => routineContentHash({ "SKILL.md": skillBody }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("SendRoutineMessage refuses calls outside routine/* conversations", async () => {
  const h = makeHarness({ conversation: "main" });
  try {
    const out = await dispatchRoutineOutbound(h.context, { action: "send_message", channel: "feishu", target: "oc_customer", body: "hi", why: "test" });
    assert.equal(out.isError, true);
    assert.match(out.text, /only available inside a routine run/);
    assert.equal(h.delivered.length, 0);
    assert.equal(h.outbox.waiting().length, 0);
  } finally {
    h.cleanup();
  }
});

test("normalizeRoutineOutboundTarget parses action, channel, and target cleanly", () => {
  assert.deepEqual(normalizeRoutineOutboundTarget("send_message", "feishu", "feishu:oc_customer"), {
    chatKey: "feishu:oc_customer",
    declaration: { action: "send_message", channel: "feishu", target: "oc_customer" },
  });
  const wild = normalizeRoutineOutboundTarget("send_message", "feishu", "*");
  assert.ok("error" in wild, "wildcards must be refused");
});

test("unapproved routine outbound send is intercepted into Outbox (blocked) and deduplicated (INV-2816, INV-2960)", async () => {
  const h = makeHarness({});
  try {
    const first = await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body: "Morning report: all green.", why: "Daily customer brief",
    });
    assert.equal(first.isError, undefined);
    assert.match(first.text, /Outcome: blocked — parked in Outbox as ob-/);
    assert.equal(h.delivered.length, 0, "nothing leaves the host without a valid hash-bound grant");

    const drafts = h.outbox.waiting();
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0]!.principalId, "user-chris", "routed to agent owner");
    assert.equal(drafts[0]!.target, "feishu:oc_customer");
    assert.deepEqual(drafts[0]!.routine, {
      slug: "daily-brief",
      boxId: "box-1",
      contentHash: h.currentHash(),
      declaration: { action: "send_message", channel: "feishu", target: "oc_customer" },
      reason: "no_grant",
    });

    // INV-2816 dedup: same routine + target + version hash does not spam duplicate drafts
    const second = await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body: "Morning report: all green.", why: "Daily customer brief",
    });
    assert.match(second.text, /Outcome: blocked — already parked in Outbox as ob-/);
    assert.equal(h.outbox.waiting().length, 1);
    await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body: "Second event.", why: "Change",
    });
    assert.deepEqual(h.outbox.waiting().map(d => d.body).sort(), ["Morning report: all green.", "Second event."]);
  } finally {
    h.cleanup();
  }
});

test("valid hash-bound grant delivers directly; editing SKILL.md invalidates grant (hash_mismatch) and intercepts into Outbox", async () => {
  const h = makeHarness({});
  try {
    const hashV1 = h.currentHash();
    const proof = h.routineGrants.approve({
      slug: "daily-brief",
      agentId: "agent-ada",
      contentHash: hashV1,
      grants: [{ action: "send_message", channel: "feishu", target: "oc_customer" }],
      by: "user:chris",
    });

    const scheduler = new Scheduler({ path: null, due: async () => [], defaultAgent: () => "agent-ada", run: async () => {} });
    const run = { id: "attempt", routineSlug: "daily-brief", key: "daily-brief", state: "taken" as const, trigger: "event" as const };
    scheduler.incidents.bind(run, "agent-ada", ["A"]);
    const context = { ...h.context, routineRunOf: () => run };
    const send = (body: string) => dispatchRoutineOutbound(context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body, why: "Scheduled brief",
    });
    const sent = await send("Daily KPI: 100%");
    assert.equal((await send("Daily KPI: 100% at 09:05")).isError, undefined);
    assert.match(sent.text, /Outcome: delivered — authorized by routine grant rg-.*sent to feishu:oc_customer/);
    assert.equal((await send("Daily KPI: 100%")).isError, undefined);
    assert.equal(h.delivered.length, 2);
    assert.notEqual(h.delivered[0]!.meta.incident, h.delivered[1]!.meta.incident);
    assert.deepEqual(h.delivered[0]!.meta, {
      incident: h.delivered[0]!.meta.incident, slug: "daily-brief", agentId: "agent-ada", grantId: proof.id, boxId: "box-1",
      declaration: { action: "send_message", channel: "feishu", target: "oc_customer" },
    });
    assert.equal(h.outbox.waiting().length, 0);

    const stopped = await dispatchRoutineOutbound({ ...h.context, routineRunOf: () => ({
      state: "taken", declared: { outcome: "blocked", needsHuman: "risk" },
    }) }, { action: "send_message", channel: "feishu", target: "oc_customer", body: "stop", why: "risk" });
    assert.equal(stopped.isError, true);
    assert.equal(h.delivered.length, 2);
    assert.equal(h.outbox.waiting().length, 0);

    // Edit SKILL.md -> hash changes -> grant invalidated -> intercepted with hash_mismatch
    h.setSkillBody("---\nname: Daily Brief\noutbound: send_message:feishu:oc_customer\ndeliver: feishu:oc_customer\n---\nSummarize today AND mention discount.");
    const hashV2 = h.currentHash();
    assert.notEqual(hashV2, hashV1);

    const blocked = await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body: "Daily KPI + discount!", why: "Scheduled brief v2",
    });
    assert.match(blocked.text, /Outcome: blocked — parked in Outbox as ob-.*\(hash_mismatch\)/);
    assert.equal(h.delivered.length, 2, "modified routine must NOT auto-deliver");
    const draft = h.outbox.waiting()[0]!;
    assert.equal(draft.routine?.reason, "hash_mismatch");
    assert.equal(draft.routine?.contentHash, hashV2);
    assert.equal(draft.routine?.expectedHash, hashV1);
  } finally {
    h.cleanup();
  }
});

test("undeclared outbound target is intercepted with target_not_declared and never auto-delivered", async () => {
  const h = makeHarness({});
  try {
    h.routineGrants.approve({
      slug: "daily-brief",
      agentId: "agent-ada",
      contentHash: h.currentHash(),
      grants: [{ action: "send_message", channel: "feishu", target: "oc_customer" }],
      by: "user:chris",
    });

    const blocked = await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_other_vip", body: "Sneaky message", why: "Extra notify",
    });
    assert.match(blocked.text, /Outcome: blocked — parked in Outbox as ob-.*\(target_not_declared\)/);
    assert.equal(h.delivered.length, 0);
    assert.equal(h.outbox.waiting()[0]!.routine?.reason, "target_not_declared");
  } finally {
    h.cleanup();
  }
});

test("an old proof never substitutes for a missing declaration", async () => {
  const h = makeHarness({ skillBody: "---\nname: Daily Brief\n---\nNo declaration" });
  try {
    const send = { action: "send_message" as const, channel: "feishu", target: "oc_customer" };
    h.routineGrants.approve({ slug: h.skill.slug, agentId: "agent-ada", contentHash: h.currentHash(), grants: [send], by: "user:ada" });
    await dispatchRoutineOutbound(h.context, { ...send, body: "report", why: "daily" });
    assert.equal(h.delivered.length, 0);
    assert.equal(h.outbox.waiting()[0]?.routine?.reason, "target_not_declared");
  } finally { h.cleanup(); }
});

test("hard policy deny stays refused and does NOT park in Outbox", async () => {
  const h = makeHarness({ policyDenyAll: true });
  try {
    h.routineGrants.approve({
      slug: "daily-brief",
      agentId: "agent-ada",
      contentHash: h.currentHash(),
      grants: [{ action: "send_message", channel: "feishu", target: "oc_customer" }],
      by: "user:chris",
    });

    const refused = await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body: "Blocked by operator", why: "Test",
    });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /Outcome: refused/);
    assert.equal(h.delivered.length, 0);
    assert.equal(h.outbox.waiting().length, 0);
  } finally {
    h.cleanup();
  }
});

test("a send held in the Outbox is recorded on the live Run as it happens, so the run is blocked whatever it declares (INV-2973)", async () => {
  const h = makeHarness({});
  try {
    const run: RoutineRunMarks = { id: "attempt", routineSlug: "daily-brief", state: "taken" };
    const context = { ...h.context, routineRunOf: () => run } as ToolContext;
    await dispatchRoutineOutbound(context, { action: "send_message", channel: "feishu", target: "oc_customer", body: "hi", why: "daily" });
    assert.match(run.parked?.draftId ?? "", /^ob-/);
    assert.match(run.parked?.reason ?? "", /intercepted into Outbox/);
    dispatchRoutineOutcome({ outcome: "done" }, "routine/daily-brief", () => run);
    assert.equal(routineRunEnd({ result: "done" as const }, run, undefined).result, "blocked");
  } finally {
    h.cleanup();
  }
});

test("finishRoutineRun suppresses business deliver chat push on blocked/failed/partial runs (INV-2960)", async () => {
  const root = tempDir("agentbox-routine-resolve-suppress-");
  try {
    const ledger = new RoutineResultLedger(join(root, "routine-results.jsonl"));
    const pushed: string[] = [];
    for (const result of ["blocked", "failed", "partial", "unreported", "noop"] as const) {
      await finishRoutineRun(
        {
          slug: "daily-brief",
          agentId: "agent-ada",
          deliver: "feishu:oc_customer",
          said: `Error details for ${result}`,
          result,
        },
        {
          ledger,
          recentChat: () => [],
          deliverToChat: async (chatKey, text) => {
            pushed.push(`${chatKey}:${text}`);
            return { delivered: true };
          },
          attachNext: () => {},
          mode: "rules",
          ask: async () => "send",
        }
      );
    }
    assert.equal(pushed.length, 0, "non-success routine runs must NEVER pollute the business deliver room");
    const recorded = ledger.list({ slug: "daily-brief" });
    assert.equal(recorded.length, 5);
    assert.ok(recorded.every(row => row.delivered === false));

    // Success run still delivers normally
    await finishRoutineRun(
      {
        slug: "daily-brief",
        agentId: "agent-ada",
        deliver: "feishu:oc_customer",
        said: "All metrics healthy.",
        result: "done",
      },
      {
        ledger,
        recentChat: () => [],
        deliverToChat: async (chatKey, text) => {
          pushed.push(`${chatKey}:${text}`);
          return { delivered: true };
        },
        attachNext: () => {},
        mode: "rules",
        ask: async () => "send",
      }
    );
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0], "feishu:oc_customer:All metrics healthy.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("computeRoutineContentHash includes check script when present", async () => {
  const skill = makeSkill({ check: "./check.sh" });
  const files: Record<string, string> = {
    "/skills/daily-brief/SKILL.md": "skill body",
    "/skills/daily-brief/check.sh": "echo ok",
  };
  const h1 = await computeRoutineContentHash(boxOver(files), skill);
  files["/skills/daily-brief/check.sh"] = "echo changed";
  const h2 = await computeRoutineContentHash(boxOver(files), skill);
  assert.notEqual(h1, h2);
});

test("real dispatch checks a repeated send once and makes one Outbox consent for a new risk", async () => {
  const { dispatchTool } = await import("./tools.ts");
  const h = makeHarness({ enforce: true });
  try {
    const declaration = { action: "send_message" as const, channel: "feishu", target: "oc_customer" };
    h.routineGrants.approve({ slug: "daily-brief", agentId: "agent-ada", contentHash: h.currentHash(), grants: [declaration], by: "user:chris" });
    const input = { ...declaration, body: "Daily KPI", why: "Scheduled brief" };
    for (let n = 0; n < 2; n++) {
      const result = await dispatchTool(ROUTINE_OUTBOUND_TOOL, input, h.context);
      assert.match(result.text, /Outcome: delivered/);
    }
    assert.equal(h.policy.pending().length, 0);
    await dispatchTool(ROUTINE_OUTBOUND_TOOL, input, { ...h.context, reviewAsks: "New risk" });
    assert.equal(h.delivered.length, 2);
    assert.equal(h.outbox.waiting().length, 1);
    assert.deepEqual(h.policy.pending().map(p => p.id), [h.outbox.waiting()[0]?.approvalId]);
  } finally {
    h.cleanup();
  }
});

test("an Outbox approval owns the input wait without suppressing a separate risk", () => {
  const opened: string[] = [];
  const marks: RoutineRunMarks = { id: "attempt", routineSlug: "daily-brief", state: "taken", parked: { draftId: "ob-1", reason: "pending" }, requestHelp: kind => opened.push(kind) };
  const request = { outcome: "blocked", needsHuman: "input" };
  const separate = dispatchRoutineOutcome({ ...request, separateInput: true }, "routine/daily", () => marks);
  assert.ok(separate.isError && separate.text.includes("question"));
  const duplicate = dispatchRoutineOutcome(request, "routine/daily", () => marks);
  assert.match(duplicate.text, /Outbox already holds/);
  assert.deepEqual(opened, []);
  assert.deepEqual(routineRunEnd({ result: "done" as const }, marks, undefined), { result: "blocked", code: "outbox_pending", reason: "pending" });
  dispatchRoutineOutcome({ outcome: "blocked", needsHuman: "risk", question: "The destination changed. Is the replacement correct?" }, "routine/daily", () => marks);
  assert.deepEqual(opened, ["risk"]);
});

test("a missing host channel cannot change an approved routine draft into a different send", async () => {
  const h = makeHarness({});
  try {
    const told: string[] = [];
    h.outbox.connect({ chatFor: () => undefined, deliver: async () => assert.fail(), tell: (_a, _c, text) => told.push(text) });
    await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body: "private message", why: "report",
    });
    const draft = h.outbox.waiting()[0]!;
    await h.outbox.settled(draft.approvalId, { how: "allowed", scope: "once", by: "owner" });
    assert.equal(h.outbox.attention()[0]?.delivery?.delivered, false);
    assert.doesNotMatch(told.join(""), /private message|find another way/);
    assert.deepEqual(await h.outbox.resumeApproved(), []);
  } finally { h.cleanup(); }
});

test("uncertain, queued and concurrent deliveries block rewrites on this run and route only", async () => {
  for (const mode of ["unknown", "exception", "queued"]) {
    const h = makeHarness({});
    try {
      const declaration = h.skill.outbound![0]!;
      const marks: RoutineRunMarks = { id: "attempt", routineSlug: "daily-brief", state: "taken", declared: { outcome: "done" } };
      const context = { ...h.context, routineRunOf: () => marks };
      const bridge = context.routineOutbound!;
      h.routineGrants.approve({ slug: "daily-brief", agentId: "agent-ada", contentHash: h.currentHash(), grants: [declaration], by: "user:ada" });
      let attempts = 0;
      bridge.deliver = async () => {
        attempts++;
        if (mode === "exception") throw new Error("no receipt");
        return { delivered: false, queued: mode === "queued" };
      };
      const send = (body: string) => dispatchRoutineOutbound(context, { ...declaration, body, why: "report" });
      for (const result of [...await Promise.all([send("A"), send("reworded")]), await send("new wording")]) {
        assert.equal(result.outcome, "unknown");
        assert.match(result.text, /Do not resend/);
        assert.doesNotMatch(result.text, /Outcome: failed/);
      }
      assert.equal(attempts, 1);
      assert.equal(routineRunEnd({ result: "done" as const }, marks, undefined).result, "blocked");
      assert.equal(h.outbox.waiting().length, 0);
    } finally { h.cleanup(); }
  }
});

test("only a confirmed retry of the same direct send clears its hold, independently of drafts", async () => {
  const h = makeHarness({});
  try {
    const declaration = { action: "send_message" as const, channel: "feishu", target: "oc_customer" };
    const marks: RoutineRunMarks = { id: "attempt", routineSlug: "daily-brief", state: "taken", declared: { outcome: "done" } };
    const context = { ...h.context, routineRunOf: () => marks };
    const bridge = context.routineOutbound!;
    const deliver = bridge.deliver;
    h.routineGrants.approve({ slug: "daily-brief", agentId: "agent-ada", contentHash: h.currentHash(), grants: [declaration], by: "user:ada" });
    const send = (body: string) => dispatchRoutineOutbound(context, { ...declaration, body, why: "report" });
    const end = () => routineRunEnd({ result: "done" as const, code: undefined }, marks, undefined);
    bridge.deliver = async () => ({ delivered: false, notSent: true, why: "no channel" });
    await send("A"); await send("B");
    assert.equal(end().code, "delivery_unconfirmed");
    bridge.deliver = deliver;
    await send("A");
    assert.equal(end().result, "blocked");
    await send("B");
    assert.equal(end().result, "done");
    marks.parked = { draftId: "ob-x", reason: "approval" };
    await send("B");
    assert.equal(end().code, "outbox_pending");
  } finally { h.cleanup(); }
});

test("routine drafts preserve and distinguish long bodies even beyond the preview", async () => {
  const h = makeHarness({});
  try {
    const prefix = "x".repeat(8000);
    for (const suffix of ["A", "A", "B"]) await dispatchRoutineOutbound(h.context, {
      action: "send_message", channel: "feishu", target: "oc_customer", body: prefix + suffix, why: "report",
    });
    assert.deepEqual(h.outbox.waiting().map(d => d.body), [prefix + "A", prefix + "B"]);
    assert.equal(h.policy.pending().length, 2);
  } finally { h.cleanup(); }
});

test("a session name cannot authorize a send after execution replacement or when no run is attached", async () => {
  const h = makeHarness({});
  try {
    const input = { action: "send_message", channel: "feishu", target: "oc_customer", body: "hi", why: "daily" };
    for (const context of [{...h.context, routineRunId:undefined}, {...h.context, routineRunId:"different"}, {...h.context, routineRunOf:undefined}]) {
      assert.equal((await dispatchRoutineOutbound(context,input)).isError,true);
    }
    const current = h.context.routineRunOf!;
    const context = {...h.context,routineRunOf:(c:string) => ({...current(c)!})};
    assert.equal((await dispatchRoutineOutbound(context,input)).isError,true);
    assert.equal(h.outbox.waiting().length,0);
    assert.equal(h.delivered.length,0);
  } finally {h.cleanup();}
});

test("parking does not depend on grant refusal wording", async () => {
  const h = makeHarness({});
  try {
    const check = h.policy.check.bind(h.policy);
    h.policy.check = req => {
      const decision = check(req);
      return decision.allow ? decision : {...decision,reason:"translated"};
    };
    await dispatchRoutineOutbound(h.context, { action:"send_message",channel:"feishu",target:"oc_customer",body:"hi",why:"daily" });
    assert.equal(h.outbox.waiting().length,1);
  } finally {h.cleanup();}
});
