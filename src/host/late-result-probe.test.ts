import { test } from "node:test";
import assert from "node:assert/strict";
import { runEpisode } from "./scenario.ts";
import { TaskStore } from "./tasks.ts";
import { appendFileSync } from "node:fs";
const out = (...parts: unknown[]) => appendFileSync("/tmp/late-probe.txt", parts.map(part => typeof part === "string" ? part : JSON.stringify(part)).join(" ") + "\n");
import { fixtureAdmission } from "../testing/admission.ts";

test("probe: a colleague's result for a request that is no longer the conversation's current one", async () => {
  const tasks = new TaskStore(null);
  let adaCalls = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const seen: string[] = [];
  const episode = await runEpisode({
    team: [{ name: "Ada" }, { name: "Bo" }], says: [], tasks,
    onBusEvent: event => { if (event.type.startsWith("turn_")) out("event", JSON.stringify(event).slice(0, 400)); },
    turnOpening: async (agent, messages) => { seen.push(`${agent}: ${messages.map(m => m.fromId + "|" + m.text.slice(0, 60) + "|work=" + (m.work?.id ? "yes" : "no")).join(" ; ")}`); },
    script: async ({ agent }) => {
      if (agent === "Bo") { await gate; return { say: "BO_RESULT: the quotes are in" }; }
      if (adaCalls++ === 0) return { call: "SendToAgent", input: { target_id: "Bo", message: "Collect the quotes" } };
      return { say: "Noted." };
    },
    drive: async ({ bus, frontId }) => {
      const focus = bus.workAttention!;
      const valid = focus.valid.bind(focus); focus.valid = (stamp, who) => { const ok = valid(stamp, who); if (!ok) out("valid? no", who.slice(0, 4), "gen", stamp.generation, "root gen", focus.byId(stamp.id)?.generation, new Error().stack?.split("\n").slice(2, 5).map(line => line.trim().replace(/.*src\//, "")).join(" < ")); return ok; };
      const send = bus.send.bind(bus); bus.send = input => { const ack = send(input); out("send from", input.fromId.slice(0, 4), "work:", input.work?.id.slice(0, 4), "->", ack.slice(0, 90)); return ack; };
      bus.sendFromUser(frontId, "Collect the quotes with Bo", fixtureAdmission({ conversation: "main", messageId: "first" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      const first = focus.get(frontId, "main")!;
      out("after first turn:", first.status, first.wait, first.awaiting);
      bus.sendFromUser(frontId, "Something else entirely", fixtureAdmission({ conversation: "main", messageId: "second", workRelation: "new" }));
      await bus.runExclusive(frontId, { userDriven: true, conversation: "main" });
      out("current is first:", focus.get(frontId, "main")?.id === first.id, "first:", focus.byId(first.id)?.status, focus.byId(first.id)?.wait, focus.byId(first.id)?.awaiting);
      release();
      await bus.idle();
      const after = focus.byId(first.id)!;
      out("after Bo answered:", after.status, after.wait, after.awaiting);
      out("queued for Ada:", bus.queuedCount(frontId, "main"));
    },
  });
  try {
    out(seen.join("\n"));
    out(JSON.stringify(episode.observations.filter(o => o.kind === "message" || (o as { text?: string }).text?.includes("Not sent")).map(o => ({ ...o, text: (o as { text?: string }).text?.slice(0, 160) })), null, 1));
    assert.ok(true);
  } finally { episode.cleanup(); }
});
