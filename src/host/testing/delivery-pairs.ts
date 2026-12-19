/** Every pair of events against one delivering turn, at one point of it (INV-3282, INV-3284): 81 episodes on the real stack a point, so each point is its own sweep file. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Event, FINAL, type Point, turn } from "./delivery-turn.ts";

// Every pair of things that can happen to a task, in both orders, at each point of the turn that is delivering it. Nothing
// here says what each pair should come to: three statements are held against all of them, because each defect found in
// this rule was one legitimate thing done at a moment, or after another, that no case had been written for (INV-3282).
const EVENTS: Event[] = ["accept", "done", "send-back", "sweep", "stop", "drop", "reassign", "cancel", "withdraw"];
const TAKES = new Set<Event>(["stop", "drop", "cancel", "withdraw"]);
export function pairsAt(point: Point): void {
  test(`any two events while the turn is ${point}: taken work is not gone on with, and only a delivery left standing ends it`, async () => {
    const broken: string[] = [];
    for (const first of EVENTS) for (const second of EVENTS) {
      const seen = await turn(point, [first, second]).catch((error: Error) => error);
      if (seen instanceof Error) { broken.push(`${first} then ${second}: ${seen.message}`); continue; }
      const applied = [first, second].filter((_, at) => ["applied", "true", "swept"].includes(seen.outcomes[at]!));
      const taken = applied.some(event => TAKES.has(event)), sentBack = point !== "before-submit" && applied.includes("send-back");
      const said = (line: string) => broken.push(`${first} then ${second}: ${line} ${JSON.stringify(seen)}`);
      if (taken && seen.ends[0] === "completed") said("the turn went on to its end after its work was taken from it");
      if (taken && point !== "closing" && seen.late) said("a call was dispatched after its work was taken from it");
      if (seen.closed === "delivery" && (applied.some(event => event !== "stop" && TAKES.has(event)) || sentBack)) said("ended on a delivery that no longer stood");
      if (!taken && !sentBack && !(seen.status === "done" && seen.ends[0] === "completed" && seen.reply === FINAL)) said("nothing took the work, and it did not end as delivered");
    }
    assert.deepEqual(broken, []);
  });
}
