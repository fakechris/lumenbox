/** The cards a page shows, read in one answer with the stream position it is true at (INV-2853). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { cardsNow, cardsRoute } from "./card-routes.ts";

const approvals = [{ id: "a1", agentId: "ada" }, { id: "a2", agentId: "bob" }];
const secrets = [{ id: "KEY", waitId: "w1", agentId: "ada" }, { id: "KEY", waitId: "w2", agentId: "bob" }];
const handovers = [{ id: "h1", agentId: "ada", mine: true }, { id: "h2", agentId: "ada", mine: false }];
const sources = (wait?: (row: { agentId: string }) => boolean) => ({
  position: "e1:7", approvals, secrets, handovers, wait,
  seesWait: (row: { mine: boolean }) => row.mine, seesAgent: (id: string) => id === "ada", mayReadAgent: (id: string) => id === "ada",
});

test("one answer holds the three lists, each filtered for the reader as its own route filters it, and the position they are true at", () => {
  assert.deepEqual(cardsNow(sources()), { position: "e1:7", approvals: [approvals[0]], secrets: [secrets[0]], handovers: [handovers[0]] });
  // In an organisation a wait is seen by its own standing, not by its agent.
  const byWait = cardsNow(sources(row => row.agentId === "bob"));
  assert.deepEqual([byWait.approvals, byWait.secrets], [[approvals[1]], [secrets[1]]]);
});

test("GET /api/handover answers as before; GET /api/cards answers the three; another route is not theirs", () => {
  const sent: unknown[] = [];
  assert.equal(cardsRoute("GET /api/handover", body => sent.push(body), sources()), true);
  assert.equal(cardsRoute("GET /api/cards", body => sent.push(body), sources()), true);
  assert.equal(cardsRoute("GET /api/policy", body => sent.push(body), sources()), false);
  assert.deepEqual(sent, [{ pending: [handovers[0]] }, cardsNow(sources())]);
});
