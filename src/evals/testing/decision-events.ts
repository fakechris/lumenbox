/** Synthetic admissions for the decision sweep's in-memory scenario bus only. */
import assert from "node:assert/strict";
import type { AgentBus } from "../../agents/bus.ts";
import type { WorkStamp } from "../../agents/work-attention.ts";
import { fixtureAdmission } from "../../testing/admission.ts";
import type { holdout } from "../decision-holdout.ts";

type Event = NonNullable<typeof holdout[number]["setup"]["event"]>;

export async function otherConversation(bus: AgentBus, front: string, event: Event) {
  assert.ok(event[0] === "other-owner" || event[0] === "other-work");
  const principalId = event[0] === "other-owner" ? "visitor" : "reader";
  bus.sendFromUser(front, event[1], fixtureAdmission({ conversation: "other", principalId }));
  await bus.wake(front);
  await bus.idle();
  const other = bus.workAttention!.get(front, "other");
  assert.equal(other?.principal, principalId);
}

export async function priorNotice(bus: AgentBus, front: string, event: Event, stamp: WorkStamp, peer?: string) {
  if (event[0] === "peer") {
    assert.ok(peer);
    const result = bus.send({ fromId: peer, toId: front, text: event[1], expectResult: false });
    assert.doesNotMatch(result, /^Not sent/);
  } else if (event[0] === "late-receipt") {
    assert.equal(bus.deliverSystem(front, event[1], "main", stamp).how, "queued");
  }
  await bus.idle();
}
