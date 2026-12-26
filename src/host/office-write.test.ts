import assert from "node:assert/strict";
import { test } from "node:test";
import { bitableKeyField, chunkBlocks, dingtalkEventBody, doorIdOf, doorIdsOf, feishuDocUrl, feishuEventBody, feishuTaskBody, instantOf, markdownToFeishuBlocks, sameTitle, writeKey, writeKeyUuid } from "./office-write.ts";
import { dispatchTool } from "./tools.ts";

test("markdown becomes the document blocks Feishu documents, one paragraph per block", () => {
  const blocks = markdownToFeishuBlocks("# Q3 report\n\nRevenue grew\n12%.\n\n## Risks\n- churn\n* hiring\n1. first\n> a quote\n\n---\n```ts\nconst x = 1;\n```\nlast line");
  assert.deepEqual(blocks.map(block => block.block_type), [3, 2, 4, 12, 12, 13, 15, 22, 14, 2]);
  assert.deepEqual(blocks[1], { block_type: 2, text: { elements: [{ text_run: { content: "Revenue grew 12%." } }] } }, "lines of one paragraph join; a blank line splits");
  assert.deepEqual(blocks[7], { block_type: 22, divider: {} });
  assert.deepEqual(blocks[8], { block_type: 14, code: { elements: [{ text_run: { content: "const x = 1;" } }], style: { language: 63 } } });
  assert.equal(markdownToFeishuBlocks("#### deep")[0]!.block_type, 5, "deeper headings fold into heading3");
});

test("at most fifty blocks a call, in order", () => {
  const blocks = markdownToFeishuBlocks(Array.from({ length: 120 }, (_, n) => `- item ${n}`).join("\n"));
  const chunks = chunkBlocks(blocks);
  assert.deepEqual(chunks.map(chunk => chunk.length), [50, 50, 20]);
  assert.equal((chunks[2]![19] as { bullet: { elements: { text_run: { content: string } }[] } }).bullet.elements[0]!.text_run.content, "item 119");
});

test("each API gets its own time unit", () => {
  const start = instantOf("2026-10-03 15:00", "Asia/Shanghai")!;
  assert.equal(new Date(start).toISOString(), "2026-10-03T07:00:00.000Z", "a wall time is read in the zone given");
  assert.equal(instantOf("2026-10-03T15:00:00+08:00", "America/New_York"), start, "an explicit offset wins over the zone");
  assert.equal(instantOf("next friday", "UTC"), undefined);
  const event = feishuEventBody({ summary: "Review", startMs: start, endMs: start + 3_600_000, timezone: "Asia/Shanghai" });
  assert.deepEqual(event.start_time, { timestamp: String(start / 1000), timezone: "Asia/Shanghai" }, "calendar: seconds, as a string");
  const task = feishuTaskBody({ summary: "Ship", dueMs: start, assignees: ["ou_b"], followers: ["ou_me", "ou_b"] });
  assert.deepEqual(task.due, { timestamp: String(start), is_all_day: false }, "tasks: milliseconds, as a string");
  assert.deepEqual(task.members, [{ id: "ou_b", type: "user", role: "assignee" }, { id: "ou_me", type: "user", role: "follower" }], "an assignee is not also listed as a follower");
  const ding = dingtalkEventBody({ summary: "Review", startMs: start, endMs: start + 3_600_000, timezone: "Asia/Shanghai", attendees: ["u2"] });
  assert.deepEqual(ding.start, { dateTime: "2026-10-03T07:00:00.000Z", timeZone: "Asia/Shanghai" });
  assert.deepEqual(ding.attendees, [{ id: "u2" }]);
});

test("links and ids come from what is known, never guessed", () => {
  assert.equal(feishuDocUrl("doxA", undefined), undefined, "no tenant domain, no link");
  assert.equal(feishuDocUrl("doxA", "https://acme.feishu.cn/"), "https://acme.feishu.cn/docx/doxA");
  assert.equal(doorIdOf(["telegram:1", "feishu:ou_me"], "feishu"), "ou_me");
  assert.equal(doorIdOf(["telegram:1"], "feishu"), undefined);
  // A replaced door leaves its old id behind, earlier in the list: the newest one is the one to use.
  assert.equal(doorIdOf(["feishu:ou_old", "telegram:1", "feishu:ou_new"], "feishu"), "ou_new");
  assert.deepEqual(doorIdsOf(["feishu:ou_old", "telegram:1", "feishu:ou_new"], "feishu"), ["ou_new", "ou_old"]);
});

/** Feishu answering as its docs say: 200 with code 0 and the result under data. */
function feishuStub(override?: (url: string, body: unknown, method: string) => unknown) {
  const calls: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
  const reply = (url: string, body: unknown, method: string): unknown => {
    const overridden = override?.(url, body, method);
    if (overridden !== undefined) return overridden;
    // Lists (the duplicate check before a create) are empty unless a test says otherwise.
    if (method === "GET" && !url.includes("/calendar/users/") && (url.includes("/events?") || url.includes("/tasks?"))) return { code: 0, data: { items: [] } };
    if (method === "GET" && url.includes("/calendar/users/") && url.includes("?")) return { events: [] };
    if (url.includes("/records/search")) return { code: 0, data: { items: [] } };
    if (url.includes("/records")) return { code: 0, data: { record: { record_id: "recNEW", fields: body ?? {} } } };
    if (url.endsWith("/docx/v1/documents")) return { code: 0, data: { document: { document_id: "doxAAA", title: "Q3" } } };
    if (url.includes("/drive/v1/permissions/")) return { code: 0, data: { member: {} } };
    if (url.includes("/blocks/")) return { code: 0, data: { children: [] } };
    if (url.endsWith("/calendar/v4/calendars/primary")) return { code: 0, data: { calendars: [{ calendar: { calendar_id: "cal_app" } }] } };
    if (url.includes("/calendar/users/")) return { id: "dingEvt" };
    if (url.includes("/attendees")) return { code: 0, data: {} };
    if (url.includes("/events")) return { code: 0, data: { event: { event_id: "evt1", app_link: "https://applink.feishu.cn/evt1" } } };
    if (url.includes("/task/v2/tasks")) return { code: 0, data: { task: { guid: "t-1", url: "https://applink.feishu.cn/t-1" } } };
    if (url.includes("/oauth2/accessToken")) return {};
    return { code: 0, data: {} };
  };
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ method: init.method, url, headers: init.headers, body });
    return new Response(JSON.stringify(reply(url, body, init.method)), { status: 200 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const context = (identities: string[]) => ({
  agent: { id: "a1", profile: { name: "Ada" } },
  registry: {} as never, bus: {} as never, box: undefined,
  oauth: { bearerFor: async () => "tok-secret" },
  callerIdentities: identities,
}) as unknown as Parameters<typeof dispatchTool>[2];

test("doc_create: the document, the person who asked added so they can open it, then the body in order (INV-754)", async () => {
  const stub = feishuStub();
  try {
    const markdown = Array.from({ length: 60 }, (_, n) => `- point ${n}`).join("\n");
    const out = await dispatchTool("FeishuWrite", { action: "doc_create", title: "Q3", markdown }, context(["feishu:ou_me"]));
    assert.ok(!out.isError, out.text);
    assert.deepEqual(stub.calls.map(call => `${call.method} ${new URL(call.url).pathname}`), [
      "POST /open-apis/docx/v1/documents",
      "POST /open-apis/drive/v1/permissions/doxAAA/members",
      "POST /open-apis/docx/v1/documents/doxAAA/blocks/doxAAA/children",
      "POST /open-apis/docx/v1/documents/doxAAA/blocks/doxAAA/children",
    ]);
    assert.deepEqual(stub.calls[1]!.body, { member_type: "openid", member_id: "ou_me", perm: "full_access", type: "user" });
    assert.equal((stub.calls[2]!.body as { children: unknown[] }).children.length, 50);
    assert.equal(stub.calls[0]!.headers.Authorization, "Bearer tok-secret", "the host attaches the token");
    assert.match(out.text, /can open and edit it/);
    assert.match(out.text, /Wrote 60 block/);
    assert.doesNotMatch(out.text, /tok-secret/);
  } finally { stub.restore(); }
});

test("doc_create without knowing who asked says only the app can see it", async () => {
  const stub = feishuStub();
  try {
    const out = await dispatchTool("FeishuWrite", { action: "doc_create", title: "Q3" }, context([]));
    assert.match(out.text, /only the app can see it/);
    assert.equal(stub.calls.length, 1);
  } finally { stub.restore(); }
});

test("doc_create that comes back without a document id stops there and says the outcome is unknown", async () => {
  const stub = feishuStub(url => (url.endsWith("/docx/v1/documents") ? { code: 0, data: { document: {} } } : undefined));
  try {
    const out = await dispatchTool("FeishuWrite", { action: "doc_create", title: "Q3", markdown: "hello" }, context(["feishu:ou_me"]));
    assert.ok(out.isError, out.text);
    assert.match(out.text, /unknown/i);
    assert.match(out.text, /no document id/);
    assert.equal(stub.calls.length, 1, "no permission or block call is sent to an empty path");
  } finally { stub.restore(); }
});

test("doc_create tries the person's other Feishu ids when the newest is not this app's", async () => {
  const stub = feishuStub((url, body) =>
    url.includes("/drive/v1/permissions/") && (body as { member_id?: string }).member_id === "ou_new" ? { code: 1063001, msg: "invalid open_id" } : undefined);
  try {
    const out = await dispatchTool("FeishuWrite", { action: "doc_create", title: "Q3" }, context(["feishu:ou_old", "feishu:ou_new"]));
    assert.ok(!out.isError, out.text);
    const granted = stub.calls.filter(call => call.url.includes("/drive/v1/permissions/")).map(call => (call.body as { member_id: string }).member_id);
    assert.deepEqual(granted, ["ou_new", "ou_old"], "newest first, then the older one");
    assert.match(out.text, /can open and edit it/);
  } finally { stub.restore(); }
});

test("calendar_event with no primary calendar creates nothing and says why", async () => {
  const stub = feishuStub(url => (url.endsWith("/calendar/v4/calendars/primary") ? { code: 0, data: { calendars: [] } } : undefined));
  try {
    const out = await dispatchTool("FeishuWrite", { action: "calendar_event", summary: "Review", start: "2026-10-03 15:00", end: "2026-10-03 16:00", timezone: "Asia/Shanghai" }, context(["feishu:ou_me"]));
    assert.ok(out.isError, out.text);
    assert.match(out.text, /no primary calendar/);
    assert.equal(stub.calls.length, 1, "no event is posted to /calendars//events");
  } finally { stub.restore(); }
});

test("calendar_event: the app's calendar, then the person who asked invited so it is on theirs", async () => {
  const stub = feishuStub();
  try {
    const out = await dispatchTool("FeishuWrite", { action: "calendar_event", summary: "Review", start: "2026-10-03 15:00", end: "2026-10-03 16:00", timezone: "Asia/Shanghai" }, context(["feishu:ou_me"]));
    assert.ok(!out.isError, out.text);
    const paths = stub.calls.map(call => new URL(call.url).pathname);
    assert.deepEqual(paths, [
      "/open-apis/calendar/v4/calendars/primary",
      "/open-apis/calendar/v4/calendars/cal_app/events",
      "/open-apis/calendar/v4/calendars/cal_app/events",
      "/open-apis/calendar/v4/calendars/cal_app/events/evt1",
      "/open-apis/calendar/v4/calendars/cal_app/events/evt1/attendees",
    ], "look for it, create it, read it back, then invite");
    assert.match(stub.calls[2]!.url, /idempotency_key=[0-9a-f]{64}/, "a create carries a key made of what it writes");
    assert.deepEqual((stub.calls[4]!.body as { attendees: unknown[] }).attendees, [{ type: "user", user_id: "ou_me" }]);
    assert.match(out.text, /including the person who asked/);
    const bad = await dispatchTool("FeishuWrite", { action: "calendar_event", summary: "x", start: "2026-10-03 16:00", end: "2026-10-03 15:00" }, context([]));
    assert.ok(bad.isError, "an end before its start is refused before any call");
  } finally { stub.restore(); }
});

test("task_create: the person who asked follows it, so they can see it", async () => {
  const stub = feishuStub();
  try {
    const out = await dispatchTool("FeishuWrite", { action: "task_create", summary: "Send the deck", due: "2026-10-03" }, context(["feishu:ou_me"]));
    assert.ok(!out.isError, out.text);
    const body = stub.calls[1]!.body as { members: unknown[]; due: { is_all_day: boolean } };
    assert.deepEqual(body.members, [{ id: "ou_me", type: "user", role: "follower" }]);
    assert.equal(body.due.is_all_day, true, "a date alone is an all-day due");
  } finally { stub.restore(); }
});

test("a Feishu refusal is reported with its code, and nothing after it is attempted", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify({ code: 1770036, msg: "folder locked" }), { status: 200 });
  }) as typeof fetch;
  try {
    const out = await dispatchTool("FeishuWrite", { action: "doc_create", title: "Q3", markdown: "hello" }, context(["feishu:ou_me"]));
    assert.ok(out.isError);
    assert.match(out.text, /code 1770036.*folder locked/);
    assert.equal(calls.length, 1);
  } finally { globalThis.fetch = original; }
});

test("DingTalk: the token travels in its own header, and the event is on the person's calendar", async () => {
  const stub = feishuStub();
  try {
    const out = await dispatchTool("DingTalkWrite", { action: "calendar_event", summary: "Review", start: "2026-10-03T15:00:00+08:00", end: "2026-10-03T16:00:00+08:00", operator_union_id: "union_me" }, context(["dingtalk:union_me"]));
    assert.ok(!out.isError, out.text);
    assert.deepEqual(stub.calls.map(call => `${call.method} ${new URL(call.url).pathname}`), [
      "GET /v1.0/calendar/users/union_me/calendars/primary/events",
      "POST /v1.0/calendar/users/union_me/calendars/primary/events",
      "GET /v1.0/calendar/users/union_me/calendars/primary/events/dingEvt",
    ]);
    assert.equal(stub.calls[1]!.headers["x-acs-dingtalk-access-token"], "tok-secret");
    assert.equal(stub.calls[1]!.headers.Authorization, undefined);
    const before = stub.calls.length;
    // The app's token can act for anyone in the company, so it acts only for the person who asked.
    const someoneElse = await dispatchTool("DingTalkWrite", { action: "calendar_event", summary: "x", start: "2026-10-03", end: "2026-10-04", operator_union_id: "union_boss" }, context(["dingtalk:union_me"]));
    assert.ok(someoneElse.isError);
    assert.match(someoneElse.text, /not the DingTalk identity of the person who asked/);
    const nobody = await dispatchTool("DingTalkWrite", { action: "calendar_event", summary: "x", start: "2026-10-03", end: "2026-10-04", operator_union_id: "union_boss" }, context([]));
    assert.ok(nobody.isError, "an id named by the call is no stand-in for an asker without one");
    const unlinked = await dispatchTool("DingTalkWrite", { action: "calendar_event", summary: "x", start: "2026-10-03", end: "2026-10-04" }, context(["dingtalk:sid:outsider"]));
    assert.ok(unlinked.isError, "a chat participant's sender id is not someone DingTalk can act for");
    assert.match(unlinked.text, /no linked DingTalk identity/);
    assert.equal(stub.calls.length, before, "nothing refused reached DingTalk");
    await dispatchTool("DingTalkWrite", { action: "doc_create", name: "Notes" }, context(["dingtalk:union_me"]));
    assert.match(stub.calls.at(-1)!.url, /mineWorkspaces\?operatorId=union_me$/, "without a named id, the asker's own");
  } finally { stub.restore(); }
});

// ── writing once (INV-1395) ──────────────────────────────────────────────────────────────────

test("the same write gives the same key; a different one, a different key", () => {
  const a = writeKey("feishu", "event", "cal_app", "Review  meeting", 100, 200);
  assert.equal(a, writeKey("feishu", "event", "cal_app", " Review meeting ", 100, 200), "spacing does not count");
  assert.notEqual(a, writeKey("feishu", "event", "cal_app", "Review meeting", 100, 300));
  assert.notEqual(a, writeKey("dingtalk", "event", "cal_app", "Review meeting", 100, 200), "the door is part of the key");
  assert.equal(writeKeyUuid("feishu", "bitable", "app", "tbl", { b: 1, a: "x" }), writeKeyUuid("feishu", "bitable", "app", "tbl", { a: "x", b: 1 }), "field order does not count");
  assert.match(writeKeyUuid("feishu", "bitable", "app", "tbl", { a: 1 }), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.ok(sameTitle("Q3  review", "q3 review"));
  assert.ok(!sameTitle("Q3 review", "Q4 review"));
  assert.deepEqual(bitableKeyField({ Name: "Ada", Age: 3 }), { name: "Name", value: "Ada" });
  assert.equal(bitableKeyField({ Tags: ["a"] }), undefined, "a cell that is not a scalar cannot be searched by value");
});

test("a bitable row that already exists is not added again, and a new one is read back", async () => {
  const stub = feishuStub((url, body) => (url.includes("/records/search") && JSON.stringify(body).includes('"Ada"') ? { code: 0, data: { items: [{ record_id: "recOLD", fields: { Name: "Ada", Age: 3 } }] } } : undefined));
  try {
    const dup = await dispatchTool("FeishuWrite", { action: "bitable_add", app_token: "app", table_id: "tbl", fields: { Name: "Ada", Age: 3 } }, context([]));
    assert.ok(!dup.isError, dup.text);
    assert.match(dup.text, /duplicate_of recOLD/);
    assert.equal(stub.calls.filter(call => call.method === "POST" && call.url.includes("client_token=")).length, 0, "nothing is created");
    const fresh = await dispatchTool("FeishuWrite", { action: "bitable_add", app_token: "app", table_id: "tbl", fields: { Name: "Bob" } }, context([]));
    assert.ok(!fresh.isError, fresh.text);
    assert.match(fresh.text, /Added record recNEW\. Record recNEW is there \(read back\)/);
    const create = stub.calls.find(call => call.url.includes("client_token="))!;
    assert.equal(create.url, stub.calls.find(call => call.url.includes("client_token="))!.url);
    assert.match(create.url, /client_token=[0-9a-f-]{36}$/);
    assert.equal(stub.calls.at(-1)!.method, "GET", "the row is read back after the create");
  } finally { stub.restore(); }
});

test("a calendar event with the same title at the same time is a duplicate, not a second event", async () => {
  const stub = feishuStub((url, _body, method) => (method === "GET" && url.includes("/events?")
    ? { code: 0, data: { items: [{ event_id: "evtOLD", summary: "review", start_time: { timestamp: String(instantOf("2026-10-03 15:00", "Asia/Shanghai")! / 1000) }, end_time: { timestamp: String(Date.parse("2026-10-03T08:00:00Z") / 1000) }, app_link: "https://applink.feishu.cn/evtOLD" }] } }
    : undefined));
  try {
    const out = await dispatchTool("FeishuWrite", { action: "calendar_event", summary: "Review", start: "2026-10-03 15:00", end: "2026-10-03 16:00", timezone: "Asia/Shanghai" }, context([]));
    assert.ok(!out.isError, out.text);
    assert.match(out.text, /duplicate_of evtOLD/);
    assert.match(out.text, /applink.feishu.cn\/evtOLD/);
    const invited = await dispatchTool("FeishuWrite", { action: "calendar_event", summary: "Review", start: "2026-10-03 15:00", end: "2026-10-03 16:00", timezone: "Asia/Shanghai" }, context(["feishu:ou_me"]));
    assert.equal(invited.outcome, "unknown", "presence on the app calendar does not prove the requester was invited");
    assert.match(invited.text, /evtOLD/);
    assert.equal(stub.calls.filter(call => call.method === "POST" && call.url.includes("/events")).length, 0, "no event is posted, nobody is invited");
  } finally { stub.restore(); }
});

test("a create that cannot be read back is unknown, and says to search before writing again", async () => {
  const stub = feishuStub((url, _body, method) => (method === "GET" && /\/tasks\/t-1$/.test(url) ? { code: 1254000, msg: "not found yet" } : undefined));
  try {
    const out = await dispatchTool("FeishuWrite", { action: "task_create", summary: "Send the deck" }, context(["feishu:ou_me"]));
    assert.ok(out.isError);
    assert.match(out.text, /^Outcome: unknown/);
    assert.match(out.text, /could not be read back.*search for it before writing again/);
    const dup = await dispatchTool("FeishuWrite", { action: "task_create", summary: "send the deck" }, context(["feishu:ou_me"]));
    assert.ok(out.isError && dup.isError, "the task list is empty in the stub, so the second try reads back the same way");
  } finally { stub.restore(); }
});

test("a lost connector write reply returns unknown after one attempt, even with a caller-supplied key", async () => {
  const prior = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => { attempts++; throw new Error("lost reply"); };
  try {
    for (const method of ["GET", "PUT", "DELETE", "POST", "PATCH"]) {
      for (const headers of [{}, { "Idempotency-Key": "ticket" }]) {
        attempts = 0;
        const result = await dispatchTool("connector_request", { connector: "feishu", method, headers, path: "/item" }, context([]));
        assert.equal(result.outcome, "unknown");
        assert.equal(attempts, method === "GET" ? 2 : 1, method);
      }
    }
  } finally { globalThis.fetch = prior; }
});

const meeting = { action: "calendar_event", summary: "Planning", start: "2026-10-03T15:00:00+08:00", end: "2026-10-03T16:00:00+08:00" };
const ding = () => context(["dingtalk:union_me"]);

test("a lost, malformed or indeterminate response cannot confirm document creation or trigger replay", async () => {
  const original = globalThis.fetch;
  try {
    const valid = Response.json({ docKey: "document", workspaceId: "example", url: "https://example.org/doc" });
    for (const response of [
      new Response("<html>gateway</html>"), new Response("null"), new Response("[]"), new Response("{}"),
      Response.json({ docKey: "document", workspaceId: "example", url: "javascript:void(0)" }),
      Response.json({ docKey: "document", workspaceId: "another", url: "https://example.org/doc" }), new Response("{}", { status: 504 }),
      new Response("{}", { status: 202 }),
      Object.assign(new Response(), { text: async () => { throw new Error("stream closed"); } }),
      valid,
    ]) {
      let writes = 0;
      globalThis.fetch = async () => { writes++; return response; };
      const out = await dispatchTool("DingTalkWrite", { action: "doc_create", name: "Draft", workspace_id: "example" }, ding());
      assert.equal(writes, 1);
      if (response === valid) assert.match(out.text, /^Outcome: ok.*example.org\/doc/);
      else assert.equal(out.outcome, "unknown", out.text);
    }
  } finally { globalThis.fetch = original; }
});

test("a failed or malformed duplicate lookup never causes a create", async () => {
  for (const reply of [{ code: 500 }, {}, { events: [null], data: { items: [null] } }]) {
    const stub = feishuStub(url => /events\?|records\/search|tasks\?/.test(url) ? reply : undefined);
    try {
      const results = [
        await dispatchTool("DingTalkWrite", meeting, ding()),
        await dispatchTool("FeishuWrite", meeting, context([])),
        await dispatchTool("FeishuWrite", { action: "task_create", summary: "Plan" }, context([])),
        await dispatchTool("FeishuWrite", { action: "bitable_add", fields: { Name: "Plan" }, app_token: "app", table_id: "table" }, context([])),
      ];
      for (const result of results) assert.equal(result.outcome, "failed", result.text);
      assert.ok(stub.calls.every(c => c.method === "GET" || c.url.includes("/records/search") || c.url.endsWith("/calendars/primary")));
    } finally { stub.restore(); }
  }
});

test("DingTalk compares both instants, not just the title or the date string", async () => {
  for (const end of ["2026-10-03T08:00:00Z", "2026-10-03T07:45:00Z"]) {
    const stub = feishuStub(url => url.includes("events?") ? { events: [
      { id: "earlier", summary: meeting.summary, start: { dateTime: meeting.start }, end: { dateTime: end } },
    ] } : undefined);
    try {
      const out = await dispatchTool("DingTalkWrite", meeting, ding());
      const duplicate = end.includes("08:00");
      assert.match(out.text, duplicate ? /duplicate_of earlier/ : /dingEvt, read back/);
      assert.equal(stub.calls.filter(c => c.method === "POST").length, duplicate ? 0 : 1);
    } finally { stub.restore(); }
  }
});

test("empty or mismatched read-back preserves the accepted ID, without inviting anyone", async () => {
  for (const id of [undefined, "different"]) {
    const stub = feishuStub((url, _, method) => method === "GET" && /events\/(dingEvt|evt1)$/.test(url)
      ? { id, data: { event: { event_id: id } } } : undefined);
    try {
      const d = await dispatchTool("DingTalkWrite", meeting, ding());
      const f = await dispatchTool("FeishuWrite", meeting, context(["feishu:ou_me"]));
      assert.equal(d.outcome, "unknown");
      assert.equal(f.outcome, "unknown");
      assert.match(d.text, /dingEvt/);
      assert.match(f.text, /evt1/);
      assert.ok(!stub.calls.some(c => c.url.includes("/attendees")));
    } finally { stub.restore(); }
  }
});

test("an open task on a later page prevents a duplicate, a broken cursor cannot prove absence", async () => {
  for (const more of [true, false]) {
    const stub = feishuStub(url => !url.includes("/tasks?") ? undefined :
      url.includes("page_token=next") && !more
        ? { data: { items: [{ guid: "found", summary: "Planning" }] } }
        : { data: { items: [], has_more: true, page_token: "next" } });
    try {
      const out = await dispatchTool("FeishuWrite", { action: "task_create", summary: "Planning" }, context([]));
      assert.match(out.text, more ? /^Outcome: failed/ : /duplicate_of found/);
      assert.deepEqual(stub.calls.map(c => c.method), ["GET", "GET"]);
    } finally { stub.restore(); }
  }
});

test("DingTalk follows nextToken before creating and honours an interrupted lookup", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const stub = feishuStub(url => {
      if (url.includes("nextToken=second")) {
        if (cancel) controller.abort();
        return { events: [] };
      }
      return url.includes("events?") ? { events: [], nextToken: "second" } : undefined;
    });
    try {
      const out = await dispatchTool("DingTalkWrite", meeting, { ...ding(), signal: controller.signal });
      assert.match(out.text, cancel ? /^Outcome: failed/ : /dingEvt, read back/);
      assert.deepEqual(stub.calls.map(c => c.method), cancel ? ["GET", "GET"] : ["GET", "GET", "POST", "GET"]);
    } finally { stub.restore(); }
  }
});

test("a title collision cannot vouch for a task assignment", async () => {
  const stub = feishuStub(url => url.includes("/tasks?") ? { data: { items: [{ summary: "Planning", guid: "existing", members: [] }] } } : undefined);
  try {
    const out = await dispatchTool("FeishuWrite", { action: "task_create", summary: "Planning", assignees: ["ou_2"] }, context(["feishu:ou_me"]));
    assert.equal(out.outcome, "unknown");
    assert.match(out.text, /existing/);
    assert.equal(stub.calls.length, 1);
  } finally { stub.restore(); }
});

test("a refused second append cannot erase the first successful batch", async () => {
  let count = 0;
  const stub = feishuStub(url => url.includes("/blocks/") && ++count === 2 ? { code: 123 } : undefined);
  try {
    const out = await dispatchTool("FeishuWrite", { action: "doc_append", document_id: "doc", markdown: "# Title\n".repeat(55) }, context([]));
    assert.equal(out.outcome, "unknown");
    assert.match(out.text, /Appended 50/);
  } finally { stub.restore(); }
});
