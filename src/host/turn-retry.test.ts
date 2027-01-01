// These retries wait for real backoff. Keep their elapsed time separate from long continuation tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TestBus } from "../agents/testing/bus.ts";
import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { replyAfter, replyForMessage } from "./reply.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { type Capture, fixture, message, textBlock } from "./testing/turn-fixture.ts";
import { TRANSIENT_POLICY, TURN_FAILED_LEAD } from "./transient.ts";
import { historyToMessages, runTurn, type TranscriptEntry } from "./turn.ts";

useTempDirCleanup();

test("a dropped connection mid-turn is retried, and the turn finishes", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const capture: Capture = { params: [] };

    // Two rounds fail with a wrapped ECONNRESET — the shape a real dropped connection has — then the
    // third succeeds. Before this, the first one ended the turn and the work with it.
    let attempts = 0;
    const client = fakeModel(
      ({ index }) => {
        attempts += 1;
        if (index < 2) {
          throw new Error("fetch failed", {
            cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
          });
        }
        return message([textBlock("finished anyway")]);
      },
      { capture }
    );

    const events: { type: string; discardPartial?: boolean; kind?: string }[] = [];
    await runTurn(
      ada,
      [{ id: "m-test", fromId: "user", fromName: "user", text: "work", priority: false, receivedAt: "" }],
      new AbortController().signal,
      {
        client,
        registry,
        bus,
        box: undefined,
        resolution: undefined,
        onEvent: event => events.push(event as { type: string }),
      }
    );

    assert.equal(attempts, 3, "two failures, then a success");
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const last = transcript.at(-1);
    assert.ok(last && !("kind" in last));
    assert.match(last.text, /finished anyway/, "the turn reached its own conclusion");
    assert.equal(transcript.some(entry => !("kind" in entry) && entry.text.includes(TURN_FAILED_LEAD)), false, "a retry that succeeds leaves no failed-turn note");

    // Reported, so a watcher knows why there was a pause rather than assuming a hang.
    const retries = events.filter(event => event.type === "retrying");
    assert.equal(retries.length, 2);
    assert.equal(retries[0]?.kind, "transient");
    // Nothing had been shown, so there is no partial for the watcher to drop.
    assert.equal(retries[0]?.discardPartial, false);
  } finally {
    cleanup();
  }
});

test("a model connection timeout is retried to the limit, then the conversation records that no reply was written", { timeout: 25_000 }, async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    let attempts = 0;
    const client = fakeModel(() => {
      attempts += 1;
      throw Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" });
    });
    await assert.rejects(
      () => runTurn(
        ada,
        [{ id: "m-test", admissionKind: "person", fromId: "user", fromName: "user", text: "box在啊", priority: false, receivedAt: "" }],
        new AbortController().signal,
        { client, registry, bus, box: undefined, resolution: undefined }
      ),
      /Request timed out\./
    );
    assert.equal(attempts, TRANSIENT_POLICY.maxAttempts, "the existing transient budget, then stop");
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const note = transcript.find(entry => !("kind" in entry) && entry.role === "assistant" && entry.text.includes(TURN_FAILED_LEAD));
    assert.ok(note && !("kind" in note));
    assert.equal(note.host, true, "a chat channel must not deliver the host's note as the agent");
    assert.match(note.text, /The model connection failed and no reply was written/);
    assert.match(note.text, /Request timed out\./);
    assert.equal(replyForMessage(transcript, "m-test"), "");
    assert.equal(replyAfter(transcript, 0), "");
    const again = historyToMessages(transcript);
    assert.ok(again.some(message => {
      const content = message.content;
      const text = typeof content === "string" ? content : content.map(block => ("text" in block ? block.text : "")).join("\n");
      return text.includes(TURN_FAILED_LEAD);
    }), "the next turn can see that this round did not finish");
  } finally {
    cleanup();
  }
});

test("an overloaded provider is retried by the host alone: requests equal the host's attempts, each one seen (INV-811)", async () => {
  const { createServer } = await import("node:http");
  const { createClient } = await import("./provider.ts");
  const { CAPACITY_POLICY } = await import("./transient.ts");
  // A real upstream and a real client, as createClient builds it: the SDK's own retries would show
  // up here as requests the host never counted.
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      requests += 1;
      if (requests < CAPACITY_POLICY.maxAttempts) {
        res.writeHead(529, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      send("message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "fake-3", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } });
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "through at last" } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } });
      send("message_stop", { type: "message_stop" });
      res.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  process.env.INV811_FAKE_KEY = "test-key";
  const { registry, cleanup } = fixture();
  try {
    const client = createClient({
      label: "Fake Anthropic", model: "fake-3", maxTokens: 1000, vision: false, adaptiveThinking: false, effort: false,
      promptCaching: false, auth: "x-api-key", keyEnv: "INV811_FAKE_KEY", baseUrl: `http://127.0.0.1:${port}`,
    });
    const events: { type: string; kind?: string }[] = [];
    await runTurn(
      registry.create({ name: "Ada" }),
      [{ id: "m", fromId: "user", fromName: "user", text: "work", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined, onEvent: event => events.push(event as { type: string; kind?: string }) }
    );
    assert.equal(requests, CAPACITY_POLICY.maxAttempts, "one request per host attempt, not the host's attempts times the SDK's");
    const retries = events.filter(event => event.type === "retrying");
    assert.equal(retries.length, CAPACITY_POLICY.maxAttempts - 1, "and every retry is one the host made and reported");
    assert.ok(retries.every(event => event.kind === "capacity"));
  } finally {
    delete process.env.INV811_FAKE_KEY;
    server.close();
    cleanup();
  }
});

test("an error the provider reports inside a stream that already answered 200 is retried, as the 500 it stands for would be", async () => {
  const { createServer } = await import("node:http");
  const { createClient } = await import("./provider.ts");
  // Seen 2026-12-08: the stream opened and text arrived, then the upstream sent `api_error` ("Upstream stream
  // ended without a terminal response event"). There is no HTTP status for the SDK to report — the answer was
  // 200 — so the body's error type is all that says it is the provider's 500. It read as unknown, was not
  // retried, and the turn was lost; a real upstream and client keep this the shape the SDK really throws.
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      requests += 1;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      send("message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "fake-3", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } });
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: requests === 1 ? "half an ans" : "through at last" } });
      if (requests === 1) {
        send("error", { type: "error", error: { type: "api_error", message: "Upstream stream ended without a terminal response event" } });
        res.end();
        return;
      }
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } });
      send("message_stop", { type: "message_stop" });
      res.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  process.env.STREAM_API_ERROR_FAKE_KEY = "test-key";
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const client = createClient({
      label: "Fake Anthropic", model: "fake-3", maxTokens: 1000, vision: false, adaptiveThinking: false, effort: false,
      promptCaching: false, auth: "x-api-key", keyEnv: "STREAM_API_ERROR_FAKE_KEY", baseUrl: `http://127.0.0.1:${port}`,
    });
    const events: { type: string; kind?: string; discardPartial?: boolean }[] = [];
    await runTurn(
      ada,
      [{ id: "m", fromId: "user", fromName: "user", text: "work", priority: false, receivedAt: "" }],
      new AbortController().signal,
      { client, registry, bus: new TestBus(registry, async () => {}), box: undefined, resolution: undefined, onEvent: event => events.push(event as { type: string }) }
    );
    assert.equal(requests, 2, "the broken stream, then one retry that finished");
    const retries = events.filter(event => event.type === "retrying");
    assert.equal(retries.length, 1);
    assert.equal(retries[0]?.kind, "transient");
    assert.equal(retries[0]?.discardPartial, true, "the half answer already shown is dropped, not repeated");
    const transcript = registry.readTranscript(ada.id) as TranscriptEntry[];
    const last = transcript.at(-1);
    assert.ok(last && !("kind" in last));
    assert.match(last.text, /through at last/);
    assert.equal(transcript.some(entry => !("kind" in entry) && entry.text.includes(TURN_FAILED_LEAD)), false, "a retry that succeeds leaves no failed-turn note");
  } finally {
    delete process.env.STREAM_API_ERROR_FAKE_KEY;
    server.close();
    cleanup();
  }
});

test("a broken failure notice does not replace a model error or skip turn closure", async () => {
  const { registry, cleanup } = fixture();
  try {
    const ada = registry.create({ name: "Ada" });
    const bus = new TestBus(registry, async () => {});
    const append = registry.appendTranscript.bind(registry);
    let writes = 0;
    const ends: string[] = [];
    registry.appendTranscript = (id, entry, conversation) => {
      if (entry && typeof entry === "object" && "role" in entry && entry.role === "assistant" && "host" in entry) {
        writes++;
        throw new Error("notice unavailable");
      }
      append(id, entry, conversation);
    };
    await assert.rejects(runTurn(ada, [{ id: "ask", fromId: "user", admissionKind: "person", fromName: "user", text: "check", priority: false, receivedAt: "" }],
      new AbortController().signal, { registry, bus, box: undefined, resolution: undefined,
        client: fakeModel(() => { throw new Error("model unavailable"); }), onEnd: end => ends.push(end.how) }), /model unavailable/);
    assert.equal(writes, 1);
    assert.deepEqual(ends, ["failed"]);
  } finally { cleanup(); }
});
