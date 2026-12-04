/**
 * Deliverables and desktops through `/api/v1` on a real server (INV-2214, part 4): a deliverable is read where its work may be,
 * with a link to its kept bytes that lasts five minutes and only while its credential and its person's access do; a desktop
 * ticket opens the sandbox's view-only stream once, for its own device, is on the record with that device, and the stream
 * closes the moment the device is ended (open-desktops.ts `recheck`).
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { problemsOf } from "./routes.ts";
import { OPERATIONS, SCHEMAS, SCOPE_NAMES, type Operation, type Schema } from "./schema.ts";
import { deliverableIdOf } from "./deliverables.ts";
import { fakeBox } from "./testing/fakes.ts";

import { tempDir, useTempDirCleanup } from "../../testing/temp-dir.ts";

useTempDirCleanup();

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_PUBLIC_URL", "ANTHROPIC_API_KEY", "AGENTBOX_EXPOSURE", "AGENTBOX_TRUSTED_PROXIES", "AGENTBOX_UI_TOKEN", "AGENTBOX_NO_TOKEN"] as const;
const REPORT = Buffer.from("The December issue, final.\n");

async function server(t: TestContext) {
  const { Principals } = await import("../../host/principals.ts");
  const { AgentRegistry } = await import("../../agents/registry.ts");
  const { TaskStore } = await import("../../host/tasks.ts");
  const { writeSnapshot, digestOf } = await import("../../host/task-deliverables.ts");
  const { AttachedBoxProvisioner } = await import("../../box/provisioner.ts");
  const { startWebServer } = await import("../server.ts");
  const home = tempDir("client-api-results-");
  const previous = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, { AGENTBOX_HOME: home, AGENTBOX_PUBLIC_URL: "https://box.example.test" });
  mkdirSync(join(home, "agents"), { recursive: true });
  new Principals().save([
    { id: "dee", name: "Dee", role: "driver", identities: ["ding:dee-staff"] },
    { id: "ann", name: "Ann", role: "admin", identities: [] },
    { id: "pat", name: "Pat", role: "driver", identities: [] },
  ]);
  const registry = new AgentRegistry(join(home, "agents"));
  registry.attachBox({ id: "pat-box", name: "Pat's sandbox", kind: "attached", members: ["pat"], displayFloor: 1, workDir: "/work", createdAt: new Date().toISOString() });
  const writer = registry.create({ name: "Writer" });
  const patBot = registry.create({ name: "PatBot", boxId: "pat-box" });
  // Two pieces of work that each handed something over: Dee's, and Pat's, which Dee may not read.
  const tasksFile = join(home, "tasks.jsonl"), board = new TaskStore(tasksFile);
  const mine = board.create({ title: "The December issue", requester: "dee", assigneeId: writer.id })!;
  const theirs = board.create({ title: "Pat's errand", requester: "pat", assigneeId: patBot.id })!;
  const deliver = (taskId: string, name: string, bytes: Buffer) =>
    board.deliver(taskId, { name, path: `/work/${name}`, size: bytes.length, sha256: writeSnapshot(tasksFile, taskId, bytes), note: "the issue", at: new Date().toISOString(), by: writer.id })!;
  const report = deliver(mine.id, "issue.md", REPORT);
  const broken = deliver(mine.id, "cover.png", Buffer.from("png bytes"));
  const hidden = deliver(theirs.id, "secret.txt", Buffer.from("Pat's"));
  assert.equal(digestOf(REPORT), report.sha256);
  const box = await fakeBox(t);
  let base = "", stop: () => void = () => {};
  t.after(() => {
    stop();
    for (const key of KEYS) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    rmSync(home, { recursive: true, force: true });
  });
  stop = await startWebServer({ port: 0, host: "0.0.0.0", token: "t0k", onLog: () => {}, boxProvisioner: new AttachedBoxProvisioner({ baseUrl: `http://127.0.0.1:${box.port}`, token: "daemon" }), onReady: url => { base = url.replace("0.0.0.0", "127.0.0.1"); } });
  const operator = { authorization: "Bearer t0k", "content-type": "application/json" };
  const mint = async (body: Record<string, unknown>) => {
    const answer = await fetch(`${base}/api/client-tokens`, { method: "POST", headers: operator, body: JSON.stringify({ expiresInDays: 30, label: "t", ...body }) });
    const json = await answer.json() as { token: string; credential: { id: string } };
    assert.equal(answer.status, 200, JSON.stringify(json));
    return json;
  };
  const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
  const call = (operationId: string, init: { token?: string; id?: string; body?: unknown; query?: string } = {}) => fetch(`${base}/api/v1${op(operationId).path.replace(/\{(id|agentId)\}/, encodeURIComponent(init.id ?? ""))}${init.query ?? ""}`, {
    method: op(operationId).method, headers: { ...(init.token !== undefined ? { authorization: `Bearer ${init.token}` } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const read = async <T>(operationId: string, init: Parameters<typeof call>[1]): Promise<T> => {
    const answer = await call(operationId, init);
    const body = await answer.json() as T;
    assert.equal(answer.status, 200, `${operationId}: ${JSON.stringify(body)}`);
    assert.deepEqual(problemsOf(body, SCHEMAS[op(operationId).response] as Schema), [], `${operationId} answers its documented shape`);
    return body;
  };
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../session.ts");
  const phone = async () => {
    const shown = await fetch(`${base}/api/devices/pairing`, { method: "POST", headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(makeSession("ding:dee-staff", sessionKey("t0k"), 0, Math.floor(Date.now() / 1000)))}`, "content-type": "application/json" }, body: "{}" });
    const code = new URLSearchParams(new URL(((await shown.json()) as { link: string }).link).hash.slice(1)).get("code")!;
    const paired = await fetch(`${base}/api/v1/auth/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, deviceName: "Dee's phone", platform: "ios" }) });
    return ((await paired.json()) as { tokens: { accessToken: string; deviceId: string } }).tokens;
  };
  /** A WebSocket opened by hand: the first line of the answer, and the socket. */
  const socketTo = (path: string) => new Promise<{ status: string; socket: Socket }>((resolve, reject) => {
    const { port } = new URL(base);
    const socket = connect(Number(port), "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nhost: 127.0.0.1\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n`));
    socket.once("data", chunk => resolve({ status: chunk.toString("utf8").split("\r\n")[0]!, socket }));
    socket.once("error", reject);
  });
  return { home, base: () => base, registry, writer, patBot, mine, theirs, report, broken, hidden, tasksFile, box, mint, call, read, phone, socketTo, operator };
}

test("a deliverable is read where its work may be, and its link answers the kept bytes for five minutes while its credential and its person's access last", async t => {
  const box = await server(t);
  const dee = await box.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const work = await box.read<{ deliverables?: { id: string; name: string }[] }>("getWork", { token: dee.token, id: box.mine.id });
  const id = deliverableIdOf(box.mine.id, box.report.id);
  assert.deepEqual(work.deliverables?.map(ref => [ref.id, ref.name]), [[id, "issue.md"], [deliverableIdOf(box.mine.id, box.broken.id), "cover.png"]]);
  const found = await box.read<{ url: string; urlExpiresAt: string; sha256: string; mimeType: string }>("getDeliverable", { token: dee.token, id });
  assert.equal(found.mimeType, "text/plain; charset=utf-8");
  assert.ok(Date.parse(found.urlExpiresAt) - Date.now() <= 5 * 60_000 + 1000);
  // The link, with no credential: the bytes handed over, with their digest.
  const bytes = await fetch(`${box.base()}${found.url}`);
  assert.equal(bytes.status, 200);
  assert.ok(Buffer.from(await bytes.arrayBuffer()).equals(REPORT));
  assert.equal(bytes.headers.get("x-content-sha256"), found.sha256);
  assert.equal(bytes.headers.get("cache-control"), "no-store");
  assert.equal(bytes.headers.get("x-content-type-options"), "nosniff");
  // For this file only: the same secret under another deliverable's id is nothing.
  const other = found.url.replace(encodeURIComponent(id), encodeURIComponent(deliverableIdOf(box.mine.id, box.broken.id)));
  assert.equal((await fetch(`${box.base()}${other}`)).status, 404);
  assert.equal((await box.call("getDeliverable", { token: dee.token, id: deliverableIdOf(box.theirs.id, box.hidden.id) })).status, 404, "Pat's own deliverable, out of Dee's reach");
  assert.equal((await box.call("getDeliverable", { token: dee.token, id: deliverableIdOf(box.mine.id.replace(/./, "x"), box.hidden.id) })).status, 404);
  // A copy that no longer matches its digest is said, not served.
  const brokenLink = await box.read<{ url: string }>("getDeliverable", { token: dee.token, id: deliverableIdOf(box.mine.id, box.broken.id) });
  const { deliverablesDir } = await import("../../host/task-deliverables.ts");
  const kept = join(deliverablesDir(box.tasksFile), box.mine.id, box.broken.sha256);
  rmSync(kept, { force: true }); writeFileSync(kept, "tampered");
  assert.equal(((await (await fetch(`${box.base()}${brokenLink.url}`)).json()) as { code: string }).code, "deliverable-missing");
  // The credential revoked: its links end with it.
  assert.equal((await fetch(`${box.base()}/api/client-tokens/revoke`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: dee.credential.id }) })).status, 200);
  const ended = await fetch(`${box.base()}${found.url}`);
  assert.deepEqual([ended.status, ((await ended.json()) as { code: string }).code], [410, "link-expired"]);
  // What was handed over is a change of its own, routed as its work is, for those who may read files: told once its work next changes.
  assert.equal((await fetch(`${box.base()}/api/tasks/update`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: box.mine.id, note: "checked" }) })).status, 200);
  await fetch(`${box.base()}/api/tasks/update`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: box.theirs.id, note: "checked" }) });
  const reader = await box.mint({ principalId: "dee", scopes: ["files:read"] });
  const told = await box.read<{ items: { type: string; id: string; workId?: string }[] }>("getChanges", { token: reader.token, query: "?since=0" });
  assert.deepEqual(told.items.filter(item => item.type === "deliverable").map(item => [item.id, item.workId]).sort(), [
    [deliverableIdOf(box.mine.id, box.report.id), box.mine.id], [deliverableIdOf(box.mine.id, box.broken.id), box.mine.id],
  ].sort(), "Dee's two, each once; nothing of Pat's");
  const narrow = await box.mint({ principalId: "dee", scopes: ["work:read"] });
  assert.ok(!(await box.read<{ items: { type: string }[] }>("getChanges", { token: narrow.token, query: "?since=0" })).items.some(item => item.type === "deliverable"), "files:read is needed");
  // A service token reads deliverables of the work its view names.
  const viewer = await box.mint({ kind: "service", principalId: "ann", scopes: ["files:read"], view: { workIds: [box.mine.id] } });
  const viewed = await box.read<{ url: string }>("getDeliverable", { token: viewer.token, id });
  // Its link reads for its Admin while they are one: Ann demoted, the link ends with her role.
  const { Principals } = await import("../../host/principals.ts");
  const people = new Principals(), roster = people.list();
  people.save(roster.map(person => (person.id === "ann" ? { ...person, role: "driver" as const } : person)));
  assert.equal((await fetch(`${box.base()}${viewed.url}`)).status, 410);
  people.save(roster);
  const blind = await box.mint({ kind: "service", principalId: "ann", scopes: ["files:read"], view: { allAgents: true } });
  assert.equal((await box.call("getDeliverable", { token: blind.token, id })).status, 404, "work its view does not name");
});

test("a desktop ticket opens the view-only stream once, for its device, on the record with that device; the stream closes when the device ends; control and the relay without a ticket are refused", async t => {
  const box = await server(t);
  const tokens = await box.phone();
  assert.equal((await box.call("issueDesktopTicket", { token: tokens.accessToken, id: box.writer.id, body: { mode: "control" } })).status, 403, "v1 watches");
  assert.equal((await box.call("issueDesktopTicket", { token: tokens.accessToken, id: box.patBot.id, body: {} })).status, 404, "an agent out of reach");
  const ticket = await box.read<{ path: string; relayPath: string; mode: string }>("issueDesktopTicket", { token: tokens.accessToken, id: box.writer.id, body: { mode: "view" } });
  assert.equal(ticket.mode, "view");
  const opened = await box.socketTo(ticket.path);
  assert.match(opened.status, /^HTTP\/1\.1 101 /, opened.status);
  assert.ok(box.box.sockets.some(held => /^\/vnc-ro\/\d+\/websockify$/.test(held.path)), `the sandbox's view-only stream, never the ticket: ${box.box.sockets.map(held => held.path).join(", ")}`);
  const again = await box.socketTo(ticket.path);
  assert.match(again.status, /^HTTP\/1\.1 403 /, "one use");
  again.socket.destroy();
  // The relay's path, from a socket that is not the relay: the page's own gate, which refuses a phone (no session).
  const relayed = await box.socketTo(ticket.relayPath);
  assert.doesNotMatch(relayed.status, /^HTTP\/1\.1 101 /);
  relayed.socket.destroy();

  // A personal token's desktop closes the moment the token is revoked on the page.
  const script = await box.mint({ principalId: "dee", scopes: ["desktop:view"] });
  const scripted = await box.socketTo((await box.read<{ path: string }>("issueDesktopTicket", { token: script.token, id: box.writer.id, body: {} })).path);
  assert.match(scripted.status, /^HTTP\/1\.1 101 /);
  const scriptClosed = new Promise<void>(resolve => scripted.socket.once("close", () => resolve()));
  assert.equal((await fetch(`${box.base()}/api/client-tokens/revoke`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: script.credential.id }) })).status, 200);
  await scriptClosed;

  const closed = new Promise<void>(resolve => opened.socket.once("close", () => resolve()));
  assert.equal((await fetch(`${box.base()}/api/devices/remove`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: tokens.deviceId }) })).status, 200);
  await closed; // ended at once by open-desktops.ts's recheck, not at the next ping or an idle limit
  const records = readFileSync(join(box.home, "desktop-sessions.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(records.map(record => [record.event, record.person, record.mode, record.by, record.via, record.reason ?? "-"]), [
    ["opened", "dee", "view", "ticket", `device:${tokens.deviceId}`, "-"],
    ["opened", "dee", "view", "ticket", `token:${script.credential.id}`, "-"], ["closed", "dee", "view", "ticket", `token:${script.credential.id}`, "revoked"],
    ["closed", "dee", "view", "ticket", `device:${tokens.deviceId}`, "revoked"],
  ]);
});

test("paired desktop clipboard uses the agent's display and checks scope, box membership and drive role", async t => {
  const box = await server(t);
  const { accessToken: token } = await box.phone();
  const url = `${box.base()}/api/v1/desktops/${box.writer.id}/clipboard`;
  const paste = { text: "From the phone", paste: true };
  box.box.desktop.running = false;
  const unavailable = await box.call("desktopClipboard", { token, id: box.writer.id, body: paste });
  assert.equal(unavailable.status, 409);
  assert.equal((await unavailable.json() as { code: string }).code, "desktop-unavailable");
  assert.equal(box.box.desktop.started, 0);
  assert.deepEqual(box.box.clipboard.calls, []);
  box.box.desktop.running = true;
  const keyedRead = () => fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "idempotency-key": "clipboard-read" } });
  const copied = await keyedRead();
  assert.equal(copied.status, 200);
  assert.equal(copied.headers.get("cache-control"), "no-store");
  assert.deepEqual(await copied.json(), { text: "From the desktop" });
  assert.deepEqual(await box.read("desktopClipboard", { token, id: box.writer.id, body: paste }), { text: paste.text, pasted: true });
  assert.deepEqual(await box.read("desktopClipboard", { token, id: box.writer.id, body: { text: "" } }), { text: "" });
  assert.deepEqual(await box.read("desktopClipboard", { token, id: box.writer.id, body: {} }), { text: "" });
  const foreign = await box.call("desktopClipboard", { token, id: box.patBot.id, body: paste });
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json() as { code: string }).code, "api-not-found");
  const viewerToken = await box.mint({ principalId: "dee", scopes: ["desktop:view"] });
  const missingScope = await box.call("desktopClipboard", { token: viewerToken.token, id: box.writer.id, body: {} });
  assert.equal(missingScope.status, 403);
  assert.equal((await missingScope.json() as { code: string }).code, "api-scope-needed");
  const ownBox = box.registry.boxOf(box.writer.id);
  const updateMembers = (members: typeof ownBox.members) => fetch(`${box.base()}/api/boxes/update`, {
    method: "POST", headers: box.operator, body: JSON.stringify({ name: ownBox.name, members }),
  });
  let update: Response | undefined;
  box.box.desktop.onList = async () => { update = await updateMembers(["pat"]); };
  const removedFromBox = await box.call("desktopClipboard", { token, id: box.writer.id, body: paste });
  assert.equal(update?.status, 200, await update?.text() ?? "membership update did not run");
  assert.equal(removedFromBox.status, 404, "membership is checked again after looking up running displays");
  assert.equal((await removedFromBox.json() as { code: string }).code, "api-not-found");
  box.box.desktop.onList = async () => {};
  assert.equal((await updateMembers(ownBox.members)).status, 200);
  const { Principals } = await import("../../host/principals.ts");
  const people = new Principals();
  people.save(people.list().map(person => person.id === "dee" ? { ...person, role: "viewer" } : person));
  const downgraded = await keyedRead();
  assert.equal(downgraded.status, 403, "role is checked before replaying clipboard text");
  assert.equal((await downgraded.json() as { code: string }).code, "desktop-clipboard-refused");
  const display = box.registry.displayIndexFor(box.writer.id);
  assert.deepEqual(box.box.clipboard.calls, [
    { path: "/clipboard/read", body: { display } },
    { path: "/clipboard/write", body: { display, ...paste } },
    { path: "/clipboard/write", body: { display, text: "" } },
    { path: "/clipboard/read", body: { display } },
  ]);
});
