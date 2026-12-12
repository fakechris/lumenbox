import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { test } from "node:test";
import { StartGate } from "../host/start-gate.ts";
import { WebhookStartup } from "./webhook-startup.ts";

const response = () => new ServerResponse(new IncomingMessage(new Socket()));

test("the startup queue is bounded and a disconnected sender frees its place without running", async () => {
  const gate = new StartGate();
  const webhooks = new WebhookStartup(gate);
  const clients = Array.from({ length: 32 }, response);
  const parked = clients.map(res => webhooks.wait(res));
  try {
    assert.equal(await webhooks.wait(response()), false, "an overflowing request is not accepted");
    clients[0]!.emit("close");
    assert.equal(await parked[0], false);
    const replacement = webhooks.wait(response());
    gate.open();
    assert.equal(await replacement, true);
    assert.ok((await Promise.all(parked.slice(1))).every(opened => opened));
    assert.equal(await webhooks.wait(response()), true, "a recovered host no longer queues");
  } finally {
    gate.fail(new Error("test cleanup"));
  }
});

test("failed recovery refuses waiting webhooks and leaves no ready path", async () => {
  const gate = new StartGate();
  const webhooks = new WebhookStartup(gate);
  const parked = webhooks.wait(response());
  gate.fail(new Error("recovery stopped"));
  assert.equal(await parked, false);
  assert.equal(await webhooks.wait(response()), false);
});

test("a timed-out webhook is not released to the scheduler later", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = new StartGate();
  const webhooks = new WebhookStartup(gate);
  const parked = webhooks.wait(response());
  t.mock.timers.tick(25_000);
  gate.open();
  assert.equal(await parked, false);
});
