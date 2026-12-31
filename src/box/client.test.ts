/**
 * Tests for how a box call fails.
 *
 * The property under test: refused, timed out, crashed and unreachable are different
 * situations with different remedies, and each answer must say which it is and what to
 * do — they used to arrive as one undifferentiated message, and the reader (model or
 * person) had to guess whether to retry, to check, or to give up.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { BoxClient, BoxError, BoxRetryLater } from "./client.ts";
import { boxErrorOutcome } from "../host/tool-outcome.ts";
import { BOXD_PROTOCOL } from "../protocol/index.ts";

function serve(
  handler: (path: string, respond: (status: number, body: string) => void) => void
): Promise<{ server: Server; url: string }> {
  return new Promise(resolvePort => {
    const server = createServer((req, res) => {
      handler(req.url ?? "", (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(body);
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolvePort({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

/** A server that records each request body and answers as a successful exec. */
function serveBodies(into: Record<string, unknown>[]): Promise<{ server: Server; url: string }> {
  return new Promise(done => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => {
        into.push(JSON.parse(body));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ stdout: "", stderr: "", exit_code: 0, timed_out: false }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      done({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function failureOf(work: Promise<unknown>): Promise<BoxError> {
  try {
    await work;
  } catch (error) {
    assert.ok(error instanceof BoxError, `expected a BoxError, got ${error}`);
    return error;
  }
  assert.fail("expected the call to fail");
}

test("each way a box call fails says which way it was, and the remedy", async () => {
  const { server, url } = await serve((path, respond) => {
    if (path === "/refused") respond(403, JSON.stringify({ error: "not yours" }));
    else if (path === "/crashed") respond(500, JSON.stringify({ error: "boom" }));
    else if (path === "/later") respond(429, JSON.stringify({ error: "Desktop 2 did not start (exited 47); it is tried again in 21 s", retryAfterMs: 20_400 }));
    else if (path === "/garbled") respond(200, "<html>not the protocol</html>");
    else respond(200, "{}");
  });
  try {
    const client = new BoxClient({ baseUrl: url, token: "t", timeoutMs: 2000 });
    const post = (path: string) =>
      (client as unknown as { post: (p: string, b: unknown) => Promise<unknown> }).post(path, {});

    const refused = await failureOf(post("/refused"));
    assert.equal(refused.kind, "refused");
    assert.match(refused.message, /refused again/);

    const crashed = await failureOf(post("/crashed"));
    assert.equal(crashed.kind, "crashed");
    assert.match(crashed.message, /effect is unknown/);

    // Not yet, and how long (INV-2966): neither "sending it again will be refused again" nor a broken box.
    const later = await failureOf(post("/later"));
    assert.ok(later instanceof BoxRetryLater);
    assert.deepEqual([later.kind, later.retryAfterMs], ["refused", 20_400]);
    assert.doesNotMatch(later.message, /refused again/);

    const garbled = await failureOf(post("/garbled"));
    assert.equal(garbled.kind, "protocol");
  } finally {
    server.close();
  }
});

test("a refused connection retains the transport failure without promising safe replay", async () => {
  const { server, url } = await serve(() => {});
  await new Promise<void>(resolve => server.close(() => resolve()));
  const client = new BoxClient({ baseUrl: url, token: "t", timeoutMs: 2000 });
  const failure = await failureOf(client.writeFile("/work/a", "once"));
  assert.equal(failure.kind, "unreachable");
  assert.match(failure.message, /outcome is unknown/);
  assert.doesNotMatch(failure.message, /safe to retry/);
  assert.ok(failure.cause instanceof Error, "retain the transport cause");
});

test("a committed request with a lost response has an unknown outcome, including a broken response body", async () => {
  for (const headersSent of [false, true]) {
    let commits = 0;
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        commits++;
        if (headersSent) { res.writeHead(200); res.write('{"path":'); setImmediate(() => res.destroy()); }
        else res.destroy();
      });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as import("node:net").AddressInfo;
    try {
      const client = new BoxClient({ baseUrl: `http://127.0.0.1:${address.port}`, token: "t", timeoutMs: 2000 });
      const failure = await failureOf(client.writeFile("/work/a", "once"));
      assert.equal(commits, 1, "the server committed, despite the failed fetch");
      assert.equal(failure.kind, "unreachable");
      assert.match(failure.message, /outcome is unknown/);
      assert.match(failure.message, /check.*before.*retry/i);
      assert.doesNotMatch(failure.message, /Nothing was delivered|safe to retry/);
      assert.ok(failure.cause instanceof Error);
    } finally { server.close(); }
  }
});

test("a timeout says the operation may still be running", async () => {
  const { server, url } = await serve(() => {
    // Never respond: the request must die by its own timer.
  });
  try {
    const client = new BoxClient({ baseUrl: url, token: "t", timeoutMs: 150 });
    const failure = await failureOf(
      (client as unknown as { post: (p: string, b: unknown) => Promise<unknown> }).post("/slow", {})
    );
    assert.equal(failure.kind, "timeout");
    assert.match(failure.message, /may still be running/);
  } finally {
    server.close();
  }
});

test("who asked rides with the command, and changes nothing about it", async () => {
  // Host housekeeping and an agent's own shell arrive on one endpoint looking
  // identical, so `mkdir` for a starter skill and anything a model typed were the same
  // (absent) line in the box's record. The label is evidence, never a permission: the
  // request is otherwise byte-for-byte what it was.
  const seen: Record<string, unknown>[] = [];
  const captured = await serveBodies(seen);
  try {
    const client = new BoxClient({ baseUrl: captured.url, token: "t", timeoutMs: 2000 });
    await client.exec("mkdir -p /home/box/work/x", { actor: "host:starter-skills" });
    await client.exec("ls", {});
    assert.equal(seen[0]?.actor, "host:starter-skills");
    assert.equal(seen[0]?.command, "mkdir -p /home/box/work/x");
    // Absent rather than invented when nobody said: the box logs it as unlabelled, and a
    // fabricated attribution would be worse than none.
    assert.equal(seen[1]?.actor, undefined);
  } finally {
    captured.server.close();
  }
});

test("legacy desktop capability discovery refuses an entire mixed write batch before dispatch", async () => {
  let posts = 0;
  const { server, url } = await serve((path, respond) => {
    if (path === "/health") respond(200, JSON.stringify({ protocol: BOXD_PROTOCOL }));
    else { posts++; respond(200, JSON.stringify({ success: false, screenshot: "image", error: "unknown native action" })); }
  });
  try {
    const client = new BoxClient({ baseUrl: url, token: "fixture" });
    const error = await failureOf(client.computer([{ action: "click", coordinate: [1, 2] }, { action: "invoke_element", ref: "old:a1" }]));
    assert.equal(error.kind, "refused");
    assert.match(error.message, /before dispatch/);
    assert.equal(posts, 0, "the first click must never reach the legacy daemon");
    await client.computer([{ action: "screenshot" }]);
    assert.equal(posts, 1, "legacy read-only inspection remains available");
  } finally { server.close(); }
});

test("a newer protocol may write when the desktop contract is present, and a missing contract still refuses the write", async () => {
  let contract = true, posts = 0;
  const desktop = { version: 1, snapshot_refs: true, final_observation: true, batch_progress: true };
  const { server, url } = await serve((path, respond) => {
    if (path === "/health") respond(200, JSON.stringify({ protocol: BOXD_PROTOCOL + 1, ...(contract ? { desktop_contract: desktop, desktop_driver: { semantic_actions: ["invoke", "set_value"] } } : {}) }));
    else { posts++; respond(200, JSON.stringify({ success: true, screenshot: "image" })); }
  });
  try {
    const client = new BoxClient({ baseUrl: url, token: "fixture" });
    await client.computer([{ action: "click", coordinate: [1, 2] }]);
    assert.equal(posts, 1, "protocol newer than this host is not a connection failure");
    contract = false;
    const refused = await failureOf(client.computer([{ action: "click", coordinate: [1, 2] }]));
    assert.equal(refused.kind, "refused");
    assert.equal(posts, 1, "a missing desktop contract refuses the write and sends nothing");
    await client.computer([{ action: "screenshot" }]);
    assert.equal(posts, 2, "read-only inspection stays available");
  } finally { server.close(); }
});

test("desktop preflight rechecks a replaced daemon and rejects missing native capabilities", async () => {
  let current = true, native = true, healthy = true, posts = 0;
  const { server, url } = await serve((path, respond) => {
    if (path === "/health") respond(healthy ? 200 : 503, JSON.stringify({ protocol: BOXD_PROTOCOL,
      ...(current ? { desktop_contract: { version: 1, snapshot_refs: true, final_observation: true, batch_progress: true } } : {}),
      ...(native ? { desktop_driver: { semantic_actions: ["invoke", "set_value"] } } : {}),
    }));
    else { posts++; respond(200, JSON.stringify({ success: true, screenshot: "image" })); }
  });
  try {
    const client = new BoxClient({ baseUrl: url, token: "fixture" });
    await client.computer([{ action: "invoke_element", ref: "snapshot:a1" }]);
    assert.equal(posts, 1);
    native = false;
    assert.equal((await failureOf(client.computer([{ action: "set_value", ref: "snapshot:a1", value: "text" }]))).kind, "refused");
    current = false;
    assert.equal((await failureOf(client.computer([{ action: "click", coordinate: [1, 2] }]))).kind, "refused");
    assert.equal((await failureOf(client.computer([{ action: "screenshot" }], { expect: { window_title: "Expected" } }))).kind, "refused");
    healthy = false;
    assert.equal((await failureOf(client.computer([{ action: "click", coordinate: [1, 2] }]))).kind, "refused");
    assert.equal(posts, 1, "unsupported or undiscoverable batches must not be dispatched");
  } finally { server.close(); }
});

test("health identifies the daemon artifact, and a failed probe cannot leave a stale current identity", async t => {
  let status = 200;
  let builtAt = "2026-02-01T00:00:00Z";
  const { server, url } = await serve((_path, respond) => respond(status, JSON.stringify({ ok: true, protocol: BOXD_PROTOCOL,
    contract: { contract: 1, engines: {}, builtAt }, version: "0.4.19", build: { version: "0.4.19", commit: "12345678" } })));
  t.after(() => server.close());
  const client = new BoxClient({ baseUrl: url, token: "test" });
  await client.health();
  assert.deepEqual(client.identity?.build, { version: "0.4.19", commit: "12345678" });
  assert.ok(client.identity?.observedAt);
  assert.equal(client.imageBuild, builtAt + "@0.4.19+12345678");
  builtAt = "private.invalid/team/image";
  await client.health();
  assert.equal(client.imageBuild, undefined);
  builtAt = "2026-03-01T00:00:00Z";
  await client.health();
  assert.equal(client.imageBuild, builtAt + "@0.4.19+12345678");
  status = 503;
  await assert.rejects(client.health());
  assert.equal(client.identity, undefined);
  assert.equal(client.imageBuild, undefined);
});

test("protocol negotiation chooses the highest shared value and accepts legacy callers", async () => {
  const { selectedProtocol, acceptsProtocol, boxCompatibility } = await import("../protocol/box-negotiation.ts");
  assert.equal(selectedProtocol({ protocol: 6, protocolMin: 3 }, 2, 4), 4);
  assert.equal(selectedProtocol({ protocol: 3, protocolMin: 1 }, 2, 4), 3);
  assert.equal(selectedProtocol({ protocol: 2 }, 1, 1), 1);
  assert.equal(selectedProtocol({}, 1, 1), undefined);
  assert.equal(selectedProtocol({ protocol: 1 }, 2, 4), undefined);
  assert.equal(boxCompatibility({ protocol: 6, protocolMin: 5 }, 2, 4), "upgrade-app");
  assert.equal(boxCompatibility({ protocol: 2, capabilities: ["exec"] }, 1, 2), "upgrade-box");
  for (const value of [undefined, "2", "4"]) assert.ok(acceptsProtocol(value, 2, 4));
  for (const value of ["1", "5", "2, 3", "2.0", ["2"]]) assert.ok(!acceptsProtocol(value, 2, 4));
});

test("reprobe optional writes after reconnect and send the selected protocol only when known", async t => {
  let checks = 0;
  let capabilities = ["exec", "jobs"], protocol: number | undefined = 2;
  const requests: unknown[] = [];
  const server = createServer((req, res) => {
    if (req.url === "/health") { checks++; res.end(JSON.stringify({ ok: true, protocol, capabilities })); }
    else {
      requests.push([req.url, req.headers["x-lumenbox-protocol"]]);
      res.end("{}");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const client = new BoxClient({ baseUrl: `http://127.0.0.1:${address.port}`, token: "fixture" });
  const part = { path: "probe", id: "12345678", offset: 0, abort: true };
  await assert.rejects(client.uploadPart(part), /fs.upload-part/);
  assert.equal(boxErrorOutcome(await failureOf(client.computer([{ action: "click", coordinate: [1, 2] }]))), "refused");
  assert.deepEqual(requests, []);
  await client.jobs();
  capabilities = [...capabilities, "fs.upload-part"];
  const before = checks;
  await client.uploadPart({ ...part, abort: false, base64: "YQ==" });
  await client.uploadPart({ ...part, offset: 1, abort: false, base64: "Yg==" });
  await client.uploadPart(part);
  assert.equal(checks - before, 1);
  protocol = undefined;
  await client.health();
  await client.jobs();
  protocol = 0;
  assert.equal(boxErrorOutcome(await failureOf(client.computer([{ action: "click", coordinate: [1, 2] }]))), "refused");
  await assert.rejects(client.exec("echo should-not-run"), /older than this host/);
  await client.jobs();
  assert.deepEqual(requests, [["/jobs", "1"], ["/fs/upload-part", "1"], ["/fs/upload-part", "1"], ["/fs/upload-part", "1"], ["/jobs", undefined], ["/jobs", undefined]]);
});

test("a spooled file can still go whole when a compatible daemon explicitly lacks part uploads", async () => {
  const { writeIntoBox } = await import("../web/box-write.ts");
  const { MissingBoxCapability } = await import("./client.ts");
  const { fileURLToPath } = await import("node:url");
  const { readFileSync } = await import("node:fs");
  const path = fileURLToPath(import.meta.url), content = readFileSync(path);
  let sent = "";
  await writeIntoBox({
    uploadPart: async () => { throw new MissingBoxCapability("fs.upload-part", undefined, "refused"); },
    uploadFile: async (dest, base64) => { sent = base64; return { path: dest, size: content.length }; },
  }, "test", { spooled: { path, size: content.length } });
  assert.equal(sent, content.toString("base64"));
});

test("a report write never falls back to ordinary writes on an older Box", async () => {
  const paths: string[] = [];
  const { server, url } = await serve((path, respond) => {
    paths.push(path);
    respond(path === "/fs/write" ? 200 : 404, "{}");
  });
  try {
    const client = new BoxClient({ baseUrl: url, token: "fixture" });
    const path = "/work/report";
    await assert.rejects(client.writeFile(path, "note", path + "2"), { kind: "refused" });
    const failure = await failureOf(client.writeFile(path, "note", path));
    assert.equal(failure.kind, "refused");
    assert.match(failure.message, /Update the Box/);
    assert.deepEqual(paths, ["/fs/write-report"]);
    await client.writeFile(path, "normal");
    assert.deepEqual(paths, ["/fs/write-report", "/fs/write"]);
  } finally { server.close(); }
});
