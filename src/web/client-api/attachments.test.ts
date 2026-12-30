/**
 * Files sent in a conversation through `/api/v1` on a real server (INV-2735): the agent's Tell keeps a copy of each file as it
 * is sent, a message names each by an opaque id beside its name, and the id opens a record and a link to those bytes — by the
 * rules a deliverable's link keeps — whatever the sandbox does to the file afterwards.
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { NEXT_CHAT_JS } from "../next-chat-ui.ts";
import { problemsOf } from "./routes.ts";
import { OPERATIONS, SCHEMAS, SCOPE_NAMES, type Operation, type Schema } from "./schema.ts";
import { conversationIdOf, attachmentIdOf } from "./conversations.ts";
import { deliverableIdOf } from "./deliverables.ts";
import { fakeBox } from "./testing/fakes.ts";
import { tempDir, useTempDirCleanup } from "../../testing/temp-dir.ts";

useTempDirCleanup();

const KEYS = ["AGENTBOX_HOME", "AGENTBOX_PUBLIC_URL", "ANTHROPIC_API_KEY", "AGENTBOX_EXPOSURE", "AGENTBOX_TRUSTED_PROXIES", "AGENTBOX_UI_TOKEN", "AGENTBOX_NO_TOKEN"] as const;
const PLAN = Buffer.from("The plan for December.\n"), NOTES = Buffer.from("Notes from the call, as sent.\n");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** The Writer, at work on Dee's plan, tells Dee one thing with two files: the plan it delivered, and notes that are only in its sandbox. */
async function sent(t: TestContext) {
  const { Principals } = await import("../../host/principals.ts");
  const { AgentRegistry } = await import("../../agents/registry.ts");
  const { HeardRecord } = await import("../../agents/heard-record.ts");
  const { TaskStore } = await import("../../host/tasks.ts");
  const { writeSnapshot } = await import("../../host/task-deliverables.ts");
  const { DOCKER_WORK } = await import("../../host/box-paths.ts");
  const { BoxClient } = await import("../../box/client.ts");
  const { Teller, tellTool } = await import("../../host/tell.ts");
  const home = tempDir("client-api-attachments-");
  const previous = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, { AGENTBOX_HOME: home, AGENTBOX_PUBLIC_URL: "https://box.example.test" });
  t.after(() => {
    for (const key of KEYS) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, "agents"), { recursive: true });
  new Principals().save([{ id: "dee", name: "Dee", role: "driver", identities: [] }, { id: "ann", name: "Ann", role: "admin", identities: [] }, { id: "pat", name: "Pat", role: "driver", identities: [] }]);
  const registry = new AgentRegistry(join(home, "agents"));
  registry.attachBox({ id: "pat-box", name: "Pat's sandbox", kind: "attached", members: ["pat"], displayFloor: 1, workDir: "/work", createdAt: new Date().toISOString() });
  const writer = registry.create({ name: "Writer" }), patBot = registry.create({ name: "PatBot", boxId: "pat-box" });
  const tasksFile = join(home, "tasks.jsonl"), board = new TaskStore(tasksFile);
  const plan = board.create({ title: "Plan the issue", requester: "dee", assigneeId: writer.id })!;
  const handed = board.deliver(plan.id, { name: "plan.md", path: `${DOCKER_WORK}/plan.md`, size: PLAN.length, sha256: writeSnapshot(tasksFile, plan.id, PLAN), note: "the plan", at: new Date().toISOString(), by: writer.id })!;
  const sandbox = await fakeBox(t), notes = `${DOCKER_WORK}/notes.txt`;
  sandbox.uploads.set(notes, NOTES);
  // The tool as a turn calls it: on Dee's plan, from the page, the sandbox on loopback.
  const logs: string[] = [];
  const teller = new Teller({ chatOf: () => undefined, toPage: () => {}, log: line => logs.push(line) }), heard = new HeardRecord(join(home, "heard"));
  const tell = async (conversation: string, turnId: string) => {
    const at = new Date().toISOString(), toolUseId = `tu-${turnId}`;
    const context = {
      agent: { id: writer.id, profile: { name: "Writer" } }, conversation, turnId, toolUseId, personWaiting: true,
      box: new BoxClient({ baseUrl: `http://127.0.0.1:${sandbox.port}`, token: "daemon" }), tasks: board, taskBinding: { taskId: plan.id },
      tell: teller, bus: { heard },
    };
    const input = { text: "Here are the plan and my notes.", files: [handed.id, notes] };
    const told = await tellTool(context as never, input);
    assert.ok(!told.isError, told.text);
    for (const entry of [
      { role: "user", text: "Send me the plan and your notes.", fromPerson: true, turnId, at },
      { role: "assistant", kind: "blocks", turnId, blocks: [{ type: "tool_use", id: toolUseId, name: "Tell", input }], at },
      { role: "user", kind: "results", turnId, blocks: [{ type: "tool_result", tool_use_id: toolUseId, content: "Outcome: ok." }], at },
      { role: "assistant", text: "Both are with you.", turnId, at },
    ]) registry.appendTranscript(writer.id, entry, conversation);
    return told.text;
  };
  await tell("main", "turn-1");
  return { home, registry, writer, patBot, plan, handed, tasksFile, sandbox, notes, tell, logs };
}

async function serve(t: TestContext, world: Awaited<ReturnType<typeof sent>>) {
  const { AttachedBoxProvisioner } = await import("../../box/provisioner.ts");
  const { startWebServer } = await import("../server.ts");
  let base = "";
  const stop = await startWebServer({ port: 0, host: "0.0.0.0", token: "t0k", onLog: () => {}, boxProvisioner: new AttachedBoxProvisioner({ baseUrl: `http://127.0.0.1:${world.sandbox.port}`, token: "daemon" }), onReady: url => { base = url.replace("0.0.0.0", "127.0.0.1"); } });
  t.after(() => stop());
  const operator = { authorization: "Bearer t0k", "content-type": "application/json" };
  const mint = async (body: Record<string, unknown>) => {
    const answer = await fetch(`${base}/api/client-tokens`, { method: "POST", headers: operator, body: JSON.stringify({ expiresInDays: 30, label: "t", ...body }) });
    const json = await answer.json() as { token: string; credential: { id: string } };
    assert.equal(answer.status, 200, JSON.stringify(json));
    return json;
  };
  const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
  const call = (operationId: string, token: string, id: string) => fetch(`${base}/api/v1${op(operationId).path.replace("{id}", encodeURIComponent(id))}`, { headers: { authorization: `Bearer ${token}` } });
  const read = async <T>(operationId: string, token: string, id: string): Promise<T> => {
    const answer = await call(operationId, token, id);
    const body = await answer.json() as T;
    assert.equal(answer.status, 200, `${operationId}: ${JSON.stringify(body)}`);
    assert.deepEqual(problemsOf(body, SCHEMAS[op(operationId).response] as Schema), [], `${operationId} answers its documented shape`);
    return body;
  };
  const refusal = async (answer: Response) => [answer.status, ((await answer.json()) as { code: string }).code];
  return { base: () => base, operator, mint, call, read, refusal };
}

type Attachment = { id: string; name: string; sizeBytes?: number; mimeType?: string; deliverableId?: string; unavailable?: true; unavailableReason?: string };
type Record_ = { id: string; conversationId: string; name: string; mimeType: string; sizeBytes: number; sha256: string; url: string; urlExpiresAt: string };

test("historical Markdown and inbox images open only through the files of the authorized conversation", async t => {
  const world = await sent(t);
  const { TaskStore } = await import("../../host/tasks.ts");
  const { writeSnapshot } = await import("../../host/task-deliverables.ts");
  const { handedFilesNote } = await import("../../channels/drop-files.ts");
  const board = new TaskStore(world.tasksFile);
  const report = board.create({ title: "Research report", requester: "dee", assigneeId: world.writer.id })!;
  const at = "2026-12-30T08:00:00.000Z", turnId = "report-turn";
  const path = "/home/box/work/research/noop-noob/对比研究.md", href = encodeURI(path);
  const bytes = Buffer.from("Historical report contents.\n");
  const item = board.deliver(report.id, { name: "对比研究.md", path, size: bytes.length, sha256: writeSnapshot(world.tasksFile, report.id, bytes), at, by: world.writer.id, run: turnId, note: "" })!;
  board.deliver(report.id, { ...item, run: "later-turn", at: "2026-12-30T09:00:00Z", sha256: writeSnapshot(world.tasksFile, report.id, NOTES) });
  const privateTask = board.create({ title: "Private report", requester: "pat", assigneeId: world.patBot.id })!;
  const privatePath = "/home/box/work/research/private/对比研究.md";
  const privateItem = board.deliver(privateTask.id, { ...item, path: privatePath, sha256: writeSnapshot(world.tasksFile, privateTask.id, bytes) })!;
  const image = Buffer.from("89504e470d0a1a0a00000000", "hex"), upload = "/home/box/work/chats/main/inbox/截图.png";
  const forged = "/home/box/work/private.png", symlink = "/home/box/work/chats/main/inbox/symlink.png";
  for (const file of [upload, forged]) world.sandbox.uploads.set(file, image);
  world.sandbox.uploads.set(path, NOTES);
  const note = (path: string) => handedFilesNote("What is this?", [{ path, mimeType: "image/png", sizeBytes: image.length }]);
  for (const entry of [
    { role: "user", fromPerson: true, text: note(upload), at, turnId },
    { role: "assistant", text: `[下载报告](${path}) [not the same file](/home/box/work/对比研究.md) [private report](${privatePath})`, at, turnId },
    { role: "user", host: true, rollover: true, text: "Do not display this handoff", at, turnId },
    { role: "user", text: "[agent] Notices:\ninternal fork report", forkReceipts: [{ id: "worker", message: "receipt" }], at, turnId },
    { role: "assistant", text: "The report is complete.", at, turnId },
    { role: "assistant", text: `[Earlier delivery](${path})`, at: "2026-12-30T08:30:00Z", turnId: "follow-up" },
    { role: "assistant", text: `[Ambiguous delivery](${path})`, at: "2026-12-30T09:30:00Z", turnId: "another-follow-up" },
    { role: "user", fromPerson: true, text: note(forged), at },
    { role: "user", fromPerson: true, text: note(symlink), at },
    { role: "user", text: "[scheduled] This turn was started automatically.", at },
  ]) world.registry.appendTranscript(world.writer.id, entry);
  const api = await serve(t, world);
  const dee = (await api.mint({ principalId: "dee", scopes: SCOPE_NAMES })).token, main = conversationIdOf(world.writer.id, "main");
  const limited = (await api.mint({ principalId: "dee", scopes: ["chat:read"] })).token;
  type Row = { kind: string; text?: string; attachments?: Attachment[]; fileReferences?: { name: string; href: string; deliverableId: string }[] };
  const load = (token: string) => api.read<{ items: Row[] }>("listMessages", token, main);
  const { items } = await load(dee);
  const ref = { href, name: item.name, deliverableId: deliverableIdOf(report.id, item.id) };
  assert.deepEqual(items.find(row => row.text?.includes("下载报告"))?.fileReferences, [ref]);
  assert.deepEqual(await api.refusal(await api.call("getDeliverable", dee, deliverableIdOf(privateTask.id, privateItem.id))), [404, "api-not-found"]);
  assert.deepEqual(items.find(row => row.text?.includes("Earlier delivery"))?.fileReferences, [ref]);
  assert.equal(items.find(row => row.text?.includes("Ambiguous delivery"))?.fileReferences, undefined);
  assert.equal((await load(limited)).items.find(row => row.text?.includes("下载报告"))?.fileReferences, undefined);
  const delivery = await api.read<Record_>("getDeliverable", dee, ref.deliverableId);
  const downloaded = await fetch(api.base() + delivery.url);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes, "not the changed sandbox file or the later delivery");
  assert.equal(downloaded.headers.get("x-content-sha256"), digest(bytes));
  const desktop = await fetch(`${api.base()}/api/transcript?agent=${world.writer.id}&conversation=main`, { headers: api.operator });
  const timeline = await desktop.json() as { text: string; fileReferences?: unknown }[];
  assert.ok(timeline.find(row => row.text?.includes("下载报告"))?.fileReferences);
  assert.ok(!JSON.stringify(timeline).includes("internal fork report"));
  const saved = await fetch(`${api.base()}/api/tasks/deliverable?task=${report.id}&id=${item.id}`, { headers: api.operator });
  assert.equal(saved.headers.get("x-content-sha256"), digest(bytes));
  assert.deepEqual(Buffer.from(await saved.arrayBuffer()), bytes);
  assert.deepEqual(items.filter(row => row.kind === "notice").map(row => row.text), ["started by a timer"]);
  assert.ok(items.some(row => row.text === "The report is complete."));
  const person = items.filter(row => row.text === "What is this?");
  assert.equal(person.length, 3, "the internal marker is not displayed");
  const [picture, forgedPath, missing] = person.map(row => row.attachments![0]!.id);
  const attachment = await api.read<Record_>("getAttachment", dee, picture!);
  assert.deepEqual([attachment.name, attachment.mimeType, attachment.sha256], ["截图.png", "image/png", digest(image)]);
  const opened = await fetch(api.base() + attachment.url);
  assert.equal(opened.status, 200);
  assert.deepEqual(Buffer.from(await opened.arrayBuffer()), image);
  assert.deepEqual(await api.refusal(await api.call("getAttachment", limited, picture!)), [404, "api-not-found"]);
  assert.deepEqual(await api.refusal(await api.call("getAttachment", dee, forgedPath!)), [404, "attachment-missing"]);
  assert.deepEqual(await api.refusal(await api.call("getAttachment", dee, missing!)), [404, "attachment-missing"]);
  world.sandbox.uploads.set(upload, Buffer.concat([image.subarray(0, image.length - 1), Buffer.from([1])]));
  assert.deepEqual(await api.refusal(await fetch(api.base() + attachment.url)), [404, "attachment-missing"], "the issued link cannot switch to different bytes");
});

test("a message's files each open by an id, to the bytes as they were sent, whatever the sandbox does to them afterwards; a lost copy is said", async t => {
  const world = await sent(t);
  const api = await serve(t, world);
  const dee = (await api.mint({ principalId: "dee", scopes: SCOPE_NAMES })).token, main = conversationIdOf(world.writer.id, "main");
  const { items } = await api.read<{ items: { kind: string; files?: string[]; attachments?: Attachment[] }[] }>("listMessages", dee, main);
  const message = items.find(item => item.files !== undefined)!;
  // Beside `files`, in its order and as many: the deliverable says which one it is; the other is a file of the conversation only.
  assert.deepEqual(message.files, ["plan.md", "notes.txt"]);
  assert.deepEqual(message.attachments?.map(file => [file.name, file.sizeBytes, file.mimeType, file.deliverableId, file.unavailable]), [
    ["plan.md", PLAN.length, "text/plain; charset=utf-8", deliverableIdOf(world.plan.id, world.handed.id), undefined],
    ["notes.txt", NOTES.length, "text/plain; charset=utf-8", undefined, undefined],
  ]);
  // A client that reads only `files` (API 1.20) reads the same message as before.
  const { attachments: _added, ...older } = (SCHEMAS.Message as { properties: Record<string, Schema> }).properties;
  assert.deepEqual(problemsOf(message, { ...SCHEMAS.Message, properties: older } as Schema, false), []);

  // The sandbox's notes change after they were sent, then go: what was sent is what opens.
  world.sandbox.uploads.set(world.notes, Buffer.from("Rewritten the next morning.\n"));
  const fetched = async (file: Attachment, bytes: Buffer) => {
    const record = await api.read<Record_>("getAttachment", dee, file.id);
    assert.deepEqual([record.id, record.conversationId, record.name, record.sizeBytes, record.sha256], [file.id, main, file.name, bytes.length, digest(bytes)]);
    assert.ok(Date.parse(record.urlExpiresAt) - Date.now() <= 5 * 60_000 + 1000);
    const answer = await fetch(`${api.base()}${record.url}`); // no credential: the link is one
    const got = Buffer.from(await answer.arrayBuffer());
    assert.equal(answer.status, 200);
    assert.ok(got.equals(bytes), `${file.name}: the bytes as sent`);
    assert.equal(answer.headers.get("x-content-sha256"), digest(got));
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.match(answer.headers.get("content-disposition") ?? "", new RegExp(`filename="${file.name}"`));
    return record;
  };
  const [plan, notes] = message.attachments!;
  await fetched(plan!, PLAN);
  const notesRecord = await fetched(notes!, NOTES);
  world.sandbox.uploads.delete(world.notes);
  await fetched(notes!, NOTES);

  // One link opens one file: the notes' secret under the plan's id is nothing.
  assert.equal((await fetch(`${api.base()}${notesRecord.url.replace(encodeURIComponent(notes!.id), encodeURIComponent(plan!.id))}`)).status, 404);
  // An id made up for this conversation with a digest sent elsewhere, or none, opens nothing.
  assert.deepEqual(await api.refusal(await api.call("getAttachment", dee, attachmentIdOf(main, digest(Buffer.from("never sent")), "x.txt"))), [404, "attachment-missing"]);
  assert.deepEqual(await api.refusal(await api.call("getAttachment", dee, "at_bm90IG9uZQ")), [404, "api-not-found"]);

  // The kept copy lost: said, by the record and by the link it gave.
  const { deliverablesDir, sentFilesKey } = await import("../../host/task-deliverables.ts");
  rmSync(join(deliverablesDir(world.tasksFile), sentFilesKey(world.writer.id, "main"), digest(NOTES)));
  assert.deepEqual(await api.refusal(await api.call("getAttachment", dee, notes!.id)), [404, "attachment-missing"]);
  assert.deepEqual(await api.refusal(await fetch(`${api.base()}${notesRecord.url}`)), [404, "attachment-missing"]);
  // And the message says so, with why (INV-2769): removed, not let go for space.
  const after = (await api.read<{ items: { attachments?: Attachment[] }[] }>("listMessages", dee, main)).items.flatMap(item => item.attachments ?? []);
  assert.deepEqual(after.map(file => [file.name, file.unavailable, file.unavailableReason]), [["plan.md", undefined, undefined], ["notes.txt", true, "removed"]]);
});

test("a copy that cannot be kept never holds a Tell back: it goes, the phone is told the file is unavailable, the agent and the log say why", async t => {
  const world = await sent(t);
  const api = await serve(t, world);
  const dee = (await api.mint({ principalId: "dee", scopes: SCOPE_NAMES })).token, side = conversationIdOf(world.writer.id, "side");
  // The store cannot take this conversation's copies: something that is not a directory stands where they go.
  const { deliverablesDir, sentFilesKey } = await import("../../host/task-deliverables.ts");
  const blocked = join(deliverablesDir(world.tasksFile), sentFilesKey(world.writer.id, "side"));
  writeFileSync(blocked, "in the way");
  const receipt = await world.tell("side", "turn-2");
  assert.match(receipt, /Sent, but the person's phone cannot open plan\.md, notes\.txt: keeping a copy as sent failed \(.+\)/);
  assert.equal(world.logs.filter(line => /^tell: (plan\.md|notes\.txt) went to .+\/side with no copy kept as sent \(.+\)/.test(line)).length, 2, world.logs.join("\n"));
  // Writable again: the next Tell keeps its copies, and says nothing about the phone.
  rmSync(blocked);
  assert.doesNotMatch(await world.tell("side", "turn-3"), /phone cannot open/);

  const { items } = await api.read<{ items: { files?: string[]; attachments?: Attachment[] }[] }>("listMessages", dee, side);
  const [first, second] = items.filter(item => item.files !== undefined);
  assert.deepEqual(first?.files, ["plan.md", "notes.txt"], "the message is in the thread");
  assert.deepEqual(first?.attachments?.map(file => [file.name, file.unavailable, file.sizeBytes, file.deliverableId]), [
    ["plan.md", true, undefined, deliverableIdOf(world.plan.id, world.handed.id)], ["notes.txt", true, undefined, undefined],
  ]);
  for (const file of first!.attachments!) assert.deepEqual(await api.refusal(await api.call("getAttachment", dee, file.id)), [404, "attachment-missing"]);
  assert.deepEqual(second?.attachments?.map(file => [file.name, file.unavailable]), [["plan.md", undefined], ["notes.txt", undefined]]);
  assert.equal((await api.read<Record_>("getAttachment", dee, second!.attachments![1]!.id)).sha256, digest(NOTES));
});

test("a file is read as its conversation is: refused to a credential that may not read it, and its link ends in five minutes or with the credential", async t => {
  const world = await sent(t);
  const api = await serve(t, world);
  const main = conversationIdOf(world.writer.id, "main");
  const dee = await api.mint({ principalId: "dee", scopes: SCOPE_NAMES });
  const { items } = await api.read<{ items: { attachments?: Attachment[] }[] }>("listMessages", dee.token, main);
  const notes = items.flatMap(item => item.attachments ?? []).find(file => file.name === "notes.txt")!;
  // PatBot's conversation is Pat's alone (its box is Pat's): an id naming it opens nothing for Dee, whatever digest it carries.
  const pats = attachmentIdOf(conversationIdOf(world.patBot.id, "main"), digest(NOTES), "notes.txt");
  assert.deepEqual(await api.refusal(await api.call("getAttachment", dee.token, pats)), [404, "api-not-found"], "a conversation Dee may not read");
  const blind = await api.mint({ kind: "service", principalId: "ann", scopes: ["chat:read"], view: { allAgents: true } });
  assert.deepEqual(await api.refusal(await api.call("getAttachment", blind.token, notes.id)), [404, "api-not-found"], "a service view without conversation text");
  const narrow = await api.mint({ principalId: "dee", scopes: ["files:read"] });
  assert.deepEqual(await api.refusal(await api.call("getAttachment", narrow.token, notes.id)), [403, "api-scope-needed"], "chat:read is needed");

  // Five minutes on, the link is over.
  const { url } = await api.read<Record_>("getAttachment", dee.token, notes.id);
  assert.equal((await fetch(`${api.base()}${url}`)).status, 200);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 5 * 60_000 + 1_000 });
  try {
    assert.deepEqual(await api.refusal(await fetch(`${api.base()}${url}`)), [410, "link-expired"]);
  } finally {
    t.mock.timers.reset();
  }
  // And it ends with its credential.
  const fresh = await api.read<Record_>("getAttachment", dee.token, notes.id);
  assert.equal((await fetch(`${api.base()}/api/client-tokens/revoke`, { method: "POST", headers: api.operator, body: JSON.stringify({ id: dee.credential.id }) })).status, 200);
  assert.deepEqual(await api.refusal(await fetch(`${api.base()}${fresh.url}`)), [410, "link-expired"]);
});

/** The page's card for a file a Tell carried (next-chat-ui.ts `toldFile`), drawn as the page draws it for this agent. */
function pageCards(agentId: string) {
  const el = (tag: string, className = "", text = "") => ({ tag, className, textContent: text, href: undefined as string | undefined });
  const context = vm.createContext({ window: {}, document: { body: { dataset: {} } }, navigator: { onLine: true, platform: "Linux" }, location: { search: "" }, next: { agents: {} }, el, t: (key: string) => key });
  vm.runInContext(NEXT_CHAT_JS, context);
  vm.runInContext(`chat.agentId = ${JSON.stringify(agentId)}`, context);
  const toldFile = vm.runInContext("toldFile", context) as (file: unknown, conversation: string) => ReturnType<typeof el>[];
  return (entries: { kind: string; files?: { name: string }[] }[], conversation: string) =>
    entries.flatMap(entry => (entry.kind === "text" ? entry.files ?? [] : [])).map(file => ({ file, drawn: [...toldFile(file, conversation)] })); // spread: an array of this realm, for deepEqual
}

test("the page opens a sent file from the copy a phone opens, never the sandbox's file now; with no copy kept, by its path as before", async t => {
  const world = await sent(t);
  const api = await serve(t, world);
  const dee = (await api.mint({ principalId: "dee", scopes: SCOPE_NAMES })).token, main = conversationIdOf(world.writer.id, "main");
  const page = async (conversation: string) => {
    const answer = await fetch(`${api.base()}/api/transcript?agent=${encodeURIComponent(world.writer.id)}&conversation=${conversation}`, { headers: api.operator });
    assert.equal(answer.status, 200);
    return pageCards(world.writer.id)((await answer.json()) as { kind: string; files?: { name: string }[] }[], conversation);
  };
  const open = async (href: string) => {
    const answer = await fetch(`${api.base()}${href}`, { headers: api.operator });
    return { status: answer.status, sha: answer.headers.get("x-content-sha256"), bytes: Buffer.from(await answer.arrayBuffer()) };
  };

  // The notes are rewritten in the sandbox, then deleted: the page's card opens the bytes the phone gets, digest for digest.
  world.sandbox.uploads.set(world.notes, Buffer.from("Rewritten the next morning.\n"));
  const [plan, notes] = await page("main");
  assert.match(plan!.drawn[0]!.href!, /^\/api\/tasks\/deliverable\?task=/, "a deliverable keeps its task's route");
  assert.match(notes!.drawn[0]!.href!, /^\/api\/sent-file\?/, "a file sent with a copy opens from it");
  const v1 = (await api.read<{ items: { attachments?: Attachment[] }[] }>("listMessages", dee, main)).items.flatMap(item => item.attachments ?? []).find(file => file.name === "notes.txt")!;
  const record = await api.read<Record_>("getAttachment", dee, v1.id);
  const phone = Buffer.from(await (await fetch(`${api.base()}${record.url}`)).arrayBuffer());
  for (const when of ["rewritten", "deleted"]) {
    const mac = await open(notes!.drawn[0]!.href!);
    assert.equal(mac.status, 200, when);
    assert.ok(mac.bytes.equals(NOTES), `${when}: the page opens the bytes as sent`);
    assert.deepEqual([digest(mac.bytes), mac.sha], [digest(phone), record.sha256], `${when}: the same bytes as /api/v1/attachments`);
    world.sandbox.uploads.delete(world.notes);
  }
  // Another conversation's name opens nothing with the same digest.
  assert.equal((await open(notes!.drawn[0]!.href!.replace("conversation=main", "conversation=side"))).status, 404);

  // A copy removed: the page says so under the name and links nowhere; the link it gave before answers 404, not the sandbox.
  world.sandbox.uploads.set(world.notes, Buffer.from("Something else entirely.\n"));
  const { deliverablesDir, sentFilesKey } = await import("../../host/task-deliverables.ts");
  rmSync(join(deliverablesDir(world.tasksFile), sentFilesKey(world.writer.id, "main"), digest(NOTES)));
  const gone = (await page("main"))[1]!;
  assert.deepEqual(gone.drawn.map(node => [node.tag, node.href, node.textContent]), [["span", undefined, "notes.txt"], ["div", undefined, "ui.next.chat.copyGone.removed"]]);
  const refused = await fetch(`${api.base()}${notes!.drawn[0]!.href!}`, { headers: api.operator });
  assert.deepEqual([refused.status, ((await refused.json()) as { code: string }).code], [404, "attachment-missing"]);

  // No copy was kept (as for a message sent before copies were): the page opens it by its path in the sandbox, as it always did.
  const blocked = join(deliverablesDir(world.tasksFile), sentFilesKey(world.writer.id, "side"));
  writeFileSync(blocked, "in the way");
  await world.tell("side", "turn-2");
  const unkept = (await page("side")).find(card => card.file.name === "notes.txt")!;
  assert.deepEqual(unkept.drawn.map(node => [node.tag, node.href]), [["a", `/api/file?download=1&path=${encodeURIComponent(world.notes)}`]]);
});
