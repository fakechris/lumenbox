import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkAttention } from "../agents/work-attention.ts";
import { fixtureAdmission } from "../testing/admission.ts";
import { approvedCallNotice } from "./approval-notice.ts";
import { registerScenarioRun } from "./scenario-routine.ts";
import { runEpisode } from "./scenario.ts";
import type { TranscriptEntry } from "./transcript-entry.ts";
import { TurnAborted } from "./turn-end.ts";
import { toDisplayEntries } from "../web/transcript.ts";

// Start at the bus admission seam. Keep the prior disposition fixed while varying
// the source and the turn's actual ending. The upstream services do not run here.
for (const source of ["peer", "job", "approval", "routine", "resume", "fork", "person"] as const) {
  const dispositions = source === "person" ? [undefined] : ["answered", "reassess"] as const;
  for (const prior of dispositions) for (const end of ["empty", "failure", "interruption", "timeout"] as const) {
    // Exercise the real provider retry budget once. Direct timeout is in turn-retry.test.ts.
    if (end === "timeout" && (source !== "job" || prior !== "answered")) continue;
    test(`${source} / ${prior ?? "new"} / ${end}: only the missing human reply may ask for a retry`, async () => {
      const focus = new WorkAttention();
      let interrupt = () => {};
      let calls = 0;
      const endings: string[] = [], notices: string[] = [];
      const episode = await runEpisode({
        workAttention: focus, team: [{ name: "Front" }, { name: "Peer" }], says: [],
        onEvent: event => { if (event.type === "text" && event.hostNotice) notices.push(event.hostNotice); },
        onBusEvent: event => {
          if (event.type === "turn_ended") endings.push(event.outcome.how === "completed" ? event.outcome.as : event.outcome.how);
        },
        script: () => {
          calls++;
          if (end === "timeout") throw Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" });
          if (end === "failure") throw new Error("model unavailable");
          if (end === "interruption") { interrupt(); throw new TurnAborted(); }
          return undefined;
        },
        drive: async ({ bus, frontId, registry }) => {
          interrupt = () => { bus.interruptAgents([frontId], "priority_message", "priority_message"); };
          const text = "Check the figures";
          if (source === "person") bus.sendFromUser(frontId, text, fixtureAdmission());
          else {
            const work = focus.begin(frontId, "main", [{ id: "request", admissionKind: "person", fromId: "user", fromName: "user", text, priority: false, receivedAt: "" }])!;
            const peer = registry.resolve("Peer")!.id;
            if (source === "peer") assert.ok(focus.link(work, frontId, peer, true, "delegation"));
            focus.settle(work, "waiting", "Awaiting checks", "dependency", prior);
            switch (source) {
              case "peer":
                assert.doesNotMatch(bus.send({ fromId: peer, toId: frontId, text, work, answering: ["delegation"], expectResult: false, relayed: true }), /Not sent/);
                break;
              case "resume":
                bus.sendFromUser(frontId, text, fixtureAdmission({ synthetic: true, work, resumeOf: { id: "reader", attempt: 1, workId: work.id } }));
                break;
              case "approval":
                bus.deliverSystem(frontId, approvedCallNotice(text, "once"), "main", work);
                break;
              case "routine":
                registerScenarioRun(bus, "routine:check", "check", []);
                bus.sendFromUser(frontId, text, fixtureAdmission({ conversation: "routine:check", steerable: false, lane: "background", synthetic: true, routineRunId: "check" }));
                break;
              case "job":
                bus.deliverSystem(frontId, text, "main", work, undefined, undefined, undefined, { jobBatch: { work, receipts: [{ jobId: "job", note: text }] } });
                break;
              case "fork":
                bus.deliverSystem(frontId, text, "main", work, undefined, undefined, undefined, { forkReceipt: "fork" });
                break;
            }
          }
          await bus.wake(frontId);
          await bus.idle();
          const current = focus.get(frontId, "main")!;
          assert.ok(calls > 0, "the injected fault was reached");
          assert.deepEqual(endings, [end === "failure" || end === "timeout" ? "failed" : end === "interruption" ? "interrupted" : "empty_output"]);
          const history = registry.readTranscript(frontId, source === "routine" ? "routine:check" : "main") as TranscriptEntry[];
          const failures = toDisplayEntries(history, []).filter(row => row.kind === "status" && ["empty", "failed", "connection"].includes(row.what));
          assert.equal(notices.length, Number(source === "person" && end === "empty"));
          assert.equal(failures.length, Number(source === "person" && end !== "interruption"));
          if (source === "person") {
            assert.equal(current.wait, end === "failure" ? "failed" : end === "interruption" ? "interrupted" : "empty_output");
          } else {
            assert.deepEqual([current.id, current.wait, current.onDrain], ["request", "dependency", prior]);
            if (source === "peer") assert.equal(current.awaiting.length, 0);
          }
        },
      });
      episode.cleanup();
    });
  }
}
