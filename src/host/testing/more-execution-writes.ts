/** Additional durable owners with their own production recovery APIs. Each
 * reader runs against a fresh copy of the home cut at the actual write site. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { HeardRecord } from "../../agents/heard-record.ts";
import { readPause, writePause } from "../../agents/pause.ts";
import { Ingress } from "../../channels/ingress.ts";
import { Claims } from "../claims.ts";
import { DelegateSessions } from "../delegate-sessions.ts";
import { FollowUpBudget } from "../follow-up-budget.ts";
import { readHandoff } from "../fork-handoff.ts";
import { ModelRetries } from "../model-retries.ts";
import { Orchestrations } from "../orchestrate.ts";
import { OutboxDrafts } from "../outbox-drafts.ts";
import { CommentLedger } from "../comments.ts";
import { PendingWork } from "../pending-work.ts";
import { PersonWaits } from "../person-waits.ts";
import { PushBudget } from "../push-budget.ts";
import { QuestionWatch } from "../question-expiry.ts";
import { QuietQueue } from "../quiet-delivery.ts";
import { RoutineResultLedger } from "../routine-resolve.ts";

const actor = { agentId: "other", agentName: "Other", conversation: "review" };
const thread = { ...actor, preset: "scripted", model: "one", cwd: "/work" };
const owners = (root: string) => {
  const path = (name: string) => join(root, "independent", name);
  return {
    dir: path("."),
    delegates: new DelegateSessions(path("delegate-sessions.json")),
    pause: () => readPause(path(".")),
    claims: new Claims(path("claims.jsonl")),
    waits: new PersonWaits(path("waits.jsonl")),
    questions: new QuestionWatch(path("questions.jsonl")),
    quiet: new QuietQueue({ path: path("quiet.jsonl"), lastPersonAt: () => undefined, answering: () => false }),
    retry: new ModelRetries(path("."), "one", 1, 1),
    pushes: new PushBudget(path("pushes.jsonl")),
    follow: new FollowUpBudget(path("follow.jsonl")),
    heard: new HeardRecord(path("heard")),
    drafts: new OutboxDrafts(path("drafts.jsonl")),
    comments: new CommentLedger(path("comments.jsonl")),
    resolutions: new RoutineResultLedger(path("results.jsonl")),
    ingress: new Ingress(path("ingress.jsonl")),
  };
};

function plans(dir: string, items: string[], reports: string[]) {
  return new Orchestrations({
    pendingWork: new PendingWork(join(dir, "pending.jsonl")),
    policy: { pending: () => [], requestConfirmation: () => assert.fail("unexpected confirmation") },
    concurrency: 1, resultsDir: join(dir, "results"), readHandoff,
    runChild: async (_agent, _conversation, _brief, _work, _parent, _scope, id) => {
      items.push(id!);
      return 'item ' + id + '\nHANDOFF: {"status":"done","reason":"ok"}';
    },
    deliver: (_agent, text) => { reports.push(text); return true; },
  });
}

export async function exerciseOwners(root: string) {
  const state = owners(root);
  mkdirSync(state.dir, { recursive: true });
  const session = state.delegates.open(thread);
  const at = new Date().toISOString();
  writePause(state.dir, { by: "person", at, reason: "stop" });
  state.claims.claim({ agentId: actor.agentId, about: "invoice" });
  (state.claims as unknown as { compact(now: Date): void }).compact(new Date());
  state.waits.ask({ ...actor, waitId: "one", at });
  const { question } = state.questions.ask({ ...actor, question: "Which?" });
  state.quiet.hold({ ...actor, text: "later", via: "local" });
  assert.ok(state.retry.reserve());
  state.pushes.setPerDay(actor.agentId, 7);
  state.follow.record("room");
  state.heard.note(actor.agentId, actor.conversation, [{ id: "said", admissionKind: "person", fromId: "user", fromName: "user", text: "now", receivedAt: at, priority: false }], () => false);
  state.heard.said(actor.agentId, actor.conversation, "turn", "reply", "reply");
  state.drafts.record({ ...actor, id: "draft", approvalId: "one", target: "room", body: "draft", kind: "message", why: "review" });
  const comment = state.comments.open({ kind: "deliverable", taskId: "t1", deliveryId: "d1", name: "a.md" }, { kind: "lines", from: 1, to: 1, quote: "" }, "person", "fix");
  state.comments.markQueued([comment.id], "person", "no-assignee");
  state.resolutions.record({ ...actor, id: "result", slug: "report", at, text: "", sha256: "empty", verdict: "pending", reason: "pending" });
  state.ingress.arrived({ id: "received", channel: "local", identity: "person", chatKey: "room", kind: "text", chars: 1, at });
  state.ingress.decided("received", "admitted");
  (state.ingress as unknown as { compact(): void }).compact();
  const items: string[] = [], reports: string[] = [];
  const plan = plans(state.dir, items, reports);
  plan.submit({ ...actor, parent: actor.conversation, plan: { brief: "Compare", prompt: "Read {{item}}", items: ["first", "second"] } });
  await plan.idle();
  assert.equal(items.length, 2);
  assert.equal(reports.length, 1);
  return async (site: string, image: string) => {
    const file = site.split(":")[0];
    const next = owners(image);
    switch (file) {
      case "host/delegate-sessions.ts": {
        const restored = next.delegates.open(thread);
        const published = site.endsWith(" renameSync");
        assert.equal(restored.resumed, published);
        assert.equal(restored.id === session.id, published);
        assert.equal(next.delegates.open({ ...thread, model: "other" }).resumed, false);
        break;
      }
      case "agents/pause.ts": assert.equal(next.pause()?.by, "person"); break;
      case "host/claims.ts": assert.equal(next.claims.claim({agentId:"rival", about:"invoice"}).ok, false); break;
      case "host/person-waits.ts": assert.equal(next.waits.get("one")?.agentId, actor.agentId); break;
      case "host/question-expiry.ts": assert.ok(next.questions.waits(question.id)); break;
      case "host/quiet-delivery.ts": assert.deepEqual(next.quiet.waiting().map(m => m.text), ["later"]); break;
      case "host/model-retries.ts": assert.equal(next.retry.reserve(), false); break;
      case "host/push-budget.ts": assert.equal(next.pushes.perDayOf(actor.agentId), 7); break;
      case "host/follow-up-budget.ts": assert.equal(next.follow.remaining("room"), state.follow.remaining("room")); break;
      case "agents/heard-record.ts": assert.equal(next.heard.get(actor.agentId, "said")?.speaker.by, "person"); break;
      case "host/outbox-drafts.ts": assert.equal(next.drafts.get("draft")?.status, "waiting"); break;
      case "host/comments.ts": assert.equal(next.comments.get(comment.id)?.entries[0]?.text, "fix"); break; // queued after it: the restart sweep sends it
      case "host/routine-resolve.ts": assert.equal(next.resolutions.lastFor("report")?.verdict, "pending"); break;
      case "channels/ingress.ts":
        assert.equal(next.ingress.list({archived:true})[0]?.id, "received");
        if (!site.endsWith(" appendLine")) assert.ok(next.ingress.decidedAlready("received"));
        break;
      case "host/orchestrate.ts": {
        const resumed: string[] = [], replies: string[] = [];
        const recovered = plans(next.dir, resumed, replies);
        assert.equal(recovered.recover().resumed, 1);
        await recovered.idle();
        assert.deepEqual(resumed, items.slice(1), "the durable first answer cannot run twice");
        assert.deepEqual(replies, reports);
      }
    }
  };
}
