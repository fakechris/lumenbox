/**
 * The client API's contract world, shared by the contract tests (contract.test.ts, contract-errors.test.ts): a real server at the
 * private level with the agents' model and sandbox on loopback, the people, agents, work and waiting decisions the tests read, and
 * for each operation a request that succeeds and a body that is well formed. Test code holding no test: named `.test.ts` so the
 * architecture guards, which read production code, pass it by (it seeds what production must not do: internal cards, agents
 * made into the default box).
 */

import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { problemsOf } from "../routes.ts";
import { fakeBox, scriptedModel } from "../testing/fakes.ts";
import { conversationIdOf } from "../conversations.ts";
import { deliverableIdOf } from "../deliverables.ts";
import { receiptIdOf } from "../receipts.ts";
import { ERRORS, OPERATIONS, SCHEMAS, SCOPE_NAMES, type ApiErrorCode, type Operation, type Schema } from "../schema.ts";
import { type TestContext } from "node:test";
import assert from "node:assert/strict";

import { tempDir, useTempDirCleanup } from "../../../testing/temp-dir.ts";

useTempDirCleanup();


export const KEYS = [
  "AGENTBOX_HOME", "AGENTBOX_UI_TOKEN", "AGENTBOX_NO_TOKEN", "AGENTBOX_PUBLIC_URL", "AGENTBOX_INSECURE", "AGENTBOX_EXPOSURE", "AGENTBOX_TRUSTED_PROXIES",
  "AGENTBOX_PROVIDER", "AGENTBOX_BASE_URL", "AGENTBOX_API_KEY", "AGENTBOX_PUSH_GATEWAY_URL", "AGENTBOX_APP_REDIRECTS",
] as const;

/**
 * A stand-in push gateway on loopback — never LumenBox's own: every body it was sent, which capabilities it answers
 * `DeviceNotRegistered` for (`gone`) or could not deliver to (`refused`), as gateway-server.ts answers `POST /v1/push/send`,
 * and whether it is `down` (answers 503, as a gateway that cannot be reached is to the sender).
 */
export async function standInGateway(t: TestContext) {
  const sent: unknown[] = [];
  const gone = new Set<string>(), refused = new Set<string>(), state = { down: false };
  const ticket = (to: string) => (gone.has(to) ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } }
    : refused.has(to) ? { status: "error", message: "the provider said no", details: { error: "InvalidCredentials", provider: "apns" } } : { status: "ok", id: "ticket" });
  const gateway = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += String(chunk); });
    req.on("end", () => {
      const body = JSON.parse(raw) as { to: string }[];
      sent.push(body);
      res.writeHead(state.down ? 503 : 200, { "content-type": "application/json" });
      res.end(state.down ? "{}" : JSON.stringify({ data: body.map(item => ticket(item.to)) }));
    });
  });
  await new Promise<void>(resolve => gateway.listen(0, "127.0.0.1", resolve));
  t.after(() => { gateway.close(); });
  return { url: `http://127.0.0.1:${(gateway.address() as { port: number }).port}`, sent, gone, refused, state };
}

export type Doc = { paths: Record<string, Record<string, { operationId: string; responses: Record<string, { "x-error-codes"?: ApiErrorCode[] }> }>> };

/** The codes a real server cannot be made to answer from outside, and where each is proved instead. */
export const PROVED_ELSEWHERE: Partial<Record<ApiErrorCode, string>> = {
  "api-internal": "frame.test.ts: a handler that throws answers 500 with the request id, and the log has the stack",
  "model-not-configured": "conversations.test.ts: a message to an agent whose model has no credential here is refused before it is taken",
  "box-not-running": "chat.test.ts: an upload to a conversation whose sandbox is not running",
  "work-continue-paused": "send-message.test.ts: paused continuation refusal passes through the send path",
  "work-continue-withdrawn": "send-message.test.ts: withdrawn continuation refusal passes through the send path",
  "goal-resume-stopped": "work-stop-scenario.test.ts: continuing stopped work returns a conflict to the client",
  "join-declined": "sign-in.test.ts: a phone whose request an Admin declined",
  "deliverable-missing": "results.test.ts: a deliverable whose kept copy no longer matches its digest",
  "attachment-missing": "attachments.test.ts: a sent file whose kept copy is lost, asked for by its id and by the link given before",};

/**
 * `door`: an organisation's DingTalk door a phone signs in through (INV-2214); off, the installation has none, as the read slice's tests were written for.
 * `urgent`: an urgent event left under "Needs you" and a routine whose windows are skipped (INV-2712, INV-2711); off, nothing of the ledgers waits on anybody.
 */
export const REPLY_ID = "undeliverable:reply:fixture-reply";
export const UNOWNED_REPLY_ID = "undeliverable:reply:fixture-unowned";
export const REPLY_TEXT = "The reply that never reached the reader.";

export async function server(t: TestContext, options: { door?: boolean; urgent?: boolean; replies?: boolean | "deferred"; forkReport?: boolean } = {}) {
  const { Principals } = await import("../../../host/principals.ts");
  const { McpTokenStore } = await import("../../mcp-tokens.ts");
  const { startWebServer } = await import("../../server.ts");
  const home = tempDir("client-api-contract-");
  const previous = Object.fromEntries(KEYS.map(key => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  // The agents' model and sandbox, on loopback (testing/fakes.ts): a turn a message starts runs and ends, and a file has somewhere to go.
  const model = await scriptedModel(t), sandbox = await fakeBox(t), gateway = await standInGateway(t);
  Object.assign(process.env, {
    AGENTBOX_HOME: home, AGENTBOX_PUBLIC_URL: "https://box.example.test", AGENTBOX_PROVIDER: "custom", AGENTBOX_BASE_URL: model.url, AGENTBOX_API_KEY: "fixture-not-real", AGENTBOX_PUSH_GATEWAY_URL: gateway.url,
    AGENTBOX_APP_REDIRECTS: `${APP_LINK},not an address`, // an app's verified https link, and an entry the server leaves out and names
  });
  mkdirSync(join(home, "agents"), { recursive: true });
  // An organisation's DingTalk door: what a phone signs in through (INV-2214), faked below as the vendor.
  if (options.door === true) {
    writeFileSync(join(home, "channels.json"), JSON.stringify({ channels: [{ id: "ding", name: "DingTalk", type: "dingtalk", incarnation: 1, boxId: "default", createdAt: new Date().toISOString() }] }));
    writeFileSync(join(home, "config.json"), JSON.stringify({ env: { DING_CLIENT_ID: "ding-app", DING_CLIENT_SECRET: "secret" } }));
  }
  const roster: { id: string; name: string; role: "admin" | "driver" | "viewer"; identities: string[] }[] = [
    { id: "ann", name: "Ann", role: "admin" as const, identities: ["ding:ann-staff"] },
    { id: "ada", name: "Ada", role: "admin" as const, identities: [] },
    { id: "dee", name: "Dee", role: "driver" as const, identities: ["ding:dee-staff", "feishu:ou_dee", "feishu:ou_dee2"] },
    { id: "ivy", name: "Ivy", role: "driver" as const, identities: ["ding:ivy-staff"] },
    { id: "vic", name: "Vic", role: "viewer" as const, identities: [] },
    { id: "gus", name: "Gus", role: "driver" as const, identities: [] },
    { id: "pat", name: "Pat", role: "driver" as const, identities: [] },
  ];
  new Principals().save(roster);
  // The world the read operations read: two agents in the installation's box (everyone's), one hidden from
  // listings, and one in Pat's own box that nobody else may enter — Admins included (docs/111 §1).
  const { AgentRegistry } = await import("../../../agents/registry.ts");
  const { TaskStore } = await import("../../../host/tasks.ts");
  const registry = new AgentRegistry(join(home, "agents"));
  registry.attachBox({ id: "pat-box", name: "Pat's sandbox", kind: "attached", members: ["pat"], displayFloor: 1, workDir: "/work", createdAt: new Date().toISOString() });
  // And Dee's own, with no agent in it yet: what `GET /boxes` lists for her (INV-2752).
  registry.attachBox({ id: "dee-box", name: "Dee's sandbox", kind: "attached", members: ["dee"], displayFloor: 1, workDir: "/work", createdAt: new Date().toISOString() });
  const writer = registry.create({ name: "Writer", title: "editor", description: "Writes the newsletter.", tags: ["media"] });
  const hidden = registry.create({ name: "Quiet", hidden: true });
  const patBot = registry.create({ name: "PatBot", boxId: "pat-box" });
  const board = new TaskStore(join(home, "tasks.jsonl"));
  // Asked for three days ago: a close may be proposed only once the requester has had time to look.
  const t1 = board.create({ title: "Plan the issue", description: "Draft the plan for the December issue.", requester: "dee", assigneeId: writer.id, conversation: "main", now: new Date(Date.now() - 3 * 24 * 3_600_000) })!;
  const t2 = board.create({ title: "Write the lead story", requester: "dee", assigneeId: writer.id, origin: { kind: "internal", parentId: t1.id } })!;
  board.update(t2.id, { status: "blocked", note: "Halfway through the draft.", waitingOn: "the photographs" }, writer.id); // a start puts "doing" back to "open"
  const t3 = board.create({ title: "Pat's private errand", requester: "pat", assigneeId: patBot.id })!;
  const t4 = board.create({ title: "Find a photographer", requester: "dee" })!;
  const t5 = board.create({ title: "Vic's own note", requester: "vic" })!;
  assert.ok("task" in board.proposeClose(t1.id, writer.id, "the plan is in the shared folder"), "the close proposal Dee is asked to answer");
  // What the Writer handed over for the plan: its kept copy, beside the board (task-deliverables.ts).
  const { writeSnapshot } = await import("../../../host/task-deliverables.ts");
  const plan = Buffer.from("The plan for December.\n");
  const handed = board.deliver(t1.id, { name: "plan.md", path: "/work/plan.md", size: plan.length, sha256: writeSnapshot(join(home, "tasks.jsonl"), t1.id, plan), note: "the plan", at: new Date().toISOString(), by: writer.id })!;
  const attachment = await seedSentFiles(home, registry, { writer: writer.id, t1: t1.id, plan: { id: handed.id, bytes: plan } });
  const ids = { deliverable: deliverableIdOf(t1.id, handed.id), attachment, writer: writer.id, hidden: hidden.id, patBot: patBot.id, t1: t1.id, t2: t2.id, t3: t3.id, t4: t4.id, t5: t5.id };
  // What waits on people (INV-2214), as the gate, the Outbox and the question watch keep it, written before the server reads them:
  // an approval for an action that leaves the box, one that stays in it, one in Pat's box nobody else may see, an Outbox draft and
  // its consent record, and a question the Writer put to Dee.
  const asked = new Date().toISOString();
  // Whose a wait is, as a turn records it (turn-principal.ts `askedBy`): the name it came under and, beside it, the roster person its door found.
  const askedBy = (person: string) => ({ principalId: person, personId: person });
  const approval = (id: string, agentId: string, description: string, more: Record<string, unknown> = {}) =>
    JSON.stringify({ at: asked, kind: "approval-requested", id, fingerprint: `fp-${id}`, agentId, ...askedBy(agentId === patBot.id ? "pat" : "dee"), description, ...more });
  writeFileSync(join(home, "policy.jsonl"), `${[
    approval("ap-reach", writer.id, "post the issue to the newsletter list", { tier: "reach", action: "send a message outside the box" }),
    approval("ap-self", writer.id, "rename draft.md to issue.md", { tier: "self" }),
    approval("ap-pat", patBot.id, "Pat's private deploy", { tier: "reach" }),
    approval("ap-unowned", writer.id, "Check the shared queue", { tier: "self", principalId: undefined, personId: undefined }),
    approval("ap-draft", writer.id, "Send the December issue to the list", { harnessResumes: true }),
    // And one Dee answered from a phone already (INV-2707): what `/inbox/receipts` has to say before anybody answers anything here.
    approval("ap-done", hidden.id, "tidy the archive", { tier: "self" }), JSON.stringify({ at: asked, kind: "approval-granted", id: "ap-done", by: "user:dee device:dev_seed" }),
  ].join("\n")}\n`);
  const { OutboxDrafts, OUTBOX_FILE } = await import("../../../host/outbox-drafts.ts");
  new OutboxDrafts(join(home, OUTBOX_FILE)).record({ ...askedBy("dee"), id: "dr-1", agentId: writer.id, agentName: "Writer", conversation: "main", kind: "message", target: "the newsletter list", body: "The December issue is out.", why: "The issue is ready", approvalId: "ap-draft" });
  const { QuestionWatch } = await import("../../../host/question-expiry.ts");
  const question = new QuestionWatch(join(home, "questions.jsonl")).ask({ agentId: writer.id, agentName: "Writer", conversation: "main", question: "Which cover, the red or the blue?", asker: "dee", ttlMs: 3_600_000 }).question;
  const questionId = question.id;
  let seedReplies = () => {};
  if (options.replies) {
    const { Deliveries, deliveriesPath } = await import("../../../host/deliveries.ts");
    const deliveries = new Deliveries(deliveriesPath(home));
    const agent = registry.create({ name: "Reply fixture" });
    const task = board.create({ title: "Prepare an answer", requester: "dee", assigneeId: agent.id, conversation: "main" })!;
    registry.appendTranscript(agent.id, { role: "assistant", text: REPLY_TEXT, at: asked });
    const rows = [REPLY_ID, UNOWNED_REPLY_ID].map(item => {
      const delivery = { id: item.split(":").at(-1)!, kind: "request" as const, agentId: agent.id, conversation: "main",
        chatKey: "feishu:oc_fixture", at: asked, before: 0, ...(item === REPLY_ID ? { taskId: task.id } : {}) };
      return { schema: "delivery-disposition/v1", id: delivery.id, delivery, at: asked, title: "Fixture reply", phase: "unknown",
        by: "fixture", reason: "The transport did not confirm delivery.", externalEffectUnconfirmed: true };
    });
    seedReplies = () => {
      for (const row of rows) deliveries.open(row.delivery);
      writeFileSync(join(home, "delivery-dispositions.jsonl"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    };
    if (options.replies === true) seedReplies();
  }
  const ledgers = await seedLedgers(home, { writer: writer.id, patBot: patBot.id }, options.urgent === true);
  const { routineConversation } = await import("../../../host/routine-session.ts");
  registry.appendTranscript(writer.id, { role: "assistant", text: "12 new subscribers this week.", at: asked }, routineConversation("digest"));
  registry.appendTranscript(writer.id, { role: "assistant", text: "Monthly summary", at: asked }, routineConversation("monthly digest"));
  const forks = await seedForks(home, { writer: writer.id, patBot: patBot.id, t1: t1.id });
  if (options.forkReport) {
    registry.appendTranscript(writer.id, { role: "assistant", text: "Last month's total was 120.", at: asked }, "fork/main-figures");
    registry.appendTranscript(writer.id, {
      role: "user", text: "[agent] Notices:\nInternal reminder: Last month's total was 120.",
      forkReceipts: [{ id: forks.done, message: "receipt" }], at: asked,
    });
  }
  // Routines' files in the installation's box (INV-2264): the Writer's `digest` on Monday mornings and `unfilled`, paused with a
  // placeholder left; and `pat-digest`, which wakes PatBot, whom only Pat may read.
  const { skillsDir } = await import("../../../host/box-paths.ts");
  const skill = (slug: string, meta: string, body: string) => sandbox.files.set(`${skillsDir(registry.defaultBox())}/${slug}/SKILL.md`, `---\n${meta}\n---\n\n${body}\n`);
  skill("digest", "name: Digest\ndescription: Use when the week's subscribers are counted.\nschedule: 0 9 * * 1\nagent: Writer", "Count the week's new subscribers.");
  skill("unfilled", "name: Unfilled\ndescription: Use when the list is posted.\nschedule: 0 8 1 1 *\nagent: Writer\npaused: true", "Post the issue to {channel}.");
  skill("pat-digest", "name: Pat's digest\ndescription: Use when Pat's week is summed up.\nschedule: 0 7 * * 5\nagent: " + patBot.id, "Sum up Pat's week.");
  // One token whose time is over, minted before the server reads the store.
  const expired = new McpTokenStore(join(home, "mcp-tokens.json")).mintClient({ kind: "personal", principalId: "dee", label: "old", scopes: SCOPE_NAMES, expiresAt: new Date(Date.now() - 60_000), by: "test" }).token;
  // And a device signed in 31 days ago and never used since: its refresh token's time is over.
  const { DeviceStore } = await import("../../device-credentials.ts");
  const staleRefresh = new DeviceStore(join(home, "devices.json"), () => {}, () => {}, () => new Date(Date.now() - 31 * 24 * 3_600_000))
    .signIn({ principalId: "dee", identity: "dee", via: "person", method: "pairing", name: "old phone", platform: "ios", scopes: SCOPE_NAMES, by: "test" }).tokens.refreshToken;
  // And one whose refresh token was spent 90 seconds ago, past the 30 seconds a device's own retry gets: presented again, it ends the device.
  let then = Date.now() - 120_000;
  const rotating = new DeviceStore(join(home, "devices.json"), () => {}, () => {}, () => new Date(then));
  const spent = rotating.signIn({ principalId: "dee", identity: "dee", via: "person", method: "pairing", name: "copied phone", platform: "android", scopes: SCOPE_NAMES, by: "test" }).tokens;
  then += 30_000;
  const current = rotating.refresh(spent.refreshToken, () => true);
  assert.ok("tokens" in current);
  const reused = { deviceId: spent.deviceId, spent: spent.refreshToken, current: current.tokens.refreshToken, access: current.tokens.accessToken };
  // DingTalk, faked: the code is the unionId it vouches for; Dee, Ivy, Ann and Bob work there, and all but Bob are on the roster.
  const employees: Record<string, string> = { "union-dee": "dee-staff", "union-ivy": "ivy-staff", "union-ann": "ann-staff", "union-bob": "bob-staff" };
  const loginFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)), body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, string>;
    if (url.href === "https://api.dingtalk.com/v1.0/oauth2/userAccessToken") return Response.json({ accessToken: body.code });
    if (url.href === "https://api.dingtalk.com/v1.0/contact/users/me") { const unionId = new Headers(init?.headers).get("x-acs-dingtalk-access-token")!; return Response.json({ unionId, nick: unionId }); }
    if (url.href === "https://api.dingtalk.com/v1.0/oauth2/accessToken") return Response.json({ accessToken: "app-token" });
    if (url.origin + url.pathname === "https://oapi.dingtalk.com/topapi/user/getbyunionid") {
      const userid = employees[body.unionid!];
      return Response.json(userid !== undefined ? { errcode: 0, result: { userid, contact_type: 0 } } : { errcode: 60121, errmsg: "none" });
    }
    throw new Error(`unexpected vendor call ${url.href}`);
  }) as typeof fetch;
  let base = "";
  const logs: string[] = [];
  const { AttachedBoxProvisioner } = await import("../../../box/provisioner.ts");
  const start = () => startWebServer({ port: 0, host: "0.0.0.0", token: "t0k", boxProvisioner: new AttachedBoxProvisioner({ baseUrl: `http://127.0.0.1:${sandbox.port}`, token: "daemon" }), loginFetch, onLog: line => logs.push(line), onReady: url => { base = url.replace("0.0.0.0", "127.0.0.1"); } });
  let stop = await start();
  /** The server stops and another starts on the same home: what a client finds after a restart. */
  const restart = async () => { stop(); stop = await start(); };
  t.after(() => {
    stop();
    for (const key of KEYS) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    rmSync(home, { recursive: true, force: true });
  });
  const operator = { authorization: "Bearer t0k", "content-type": "application/json" };
  /** A token minted through the page's route, as the operator for `principalId`. */
  const mint = async (body: Record<string, unknown>) => {
    const answer = await fetch(`${base}/api/client-tokens`, { method: "POST", headers: operator, body: JSON.stringify({ expiresInDays: 30, ...body }) });
    const json = await answer.json() as { token: string; credential: { id: string } };
    assert.equal(answer.status, 200, JSON.stringify(json));
    return json;
  };
  /** The Writer's own conversation: what `{id}` names for a conversation's operations. */
  const main = conversationIdOf(writer.id, "main");
  /** What `{id}` names when a call does not say: an agent the caller reaches, its conversation, its deliverable, or work they may read. */
  const defaultId = (path: string) => (path.startsWith("/agents") || path.startsWith("/desktops") ? writer.id : path.startsWith("/conversations") ? main : path.startsWith("/deliverables") ? ids.deliverable : path.startsWith("/attachments") ? ids.attachment
    : path.startsWith("/inbox/receipts") ? receiptIdOf("approval\nap-done") : path.endsWith("/reply") ? REPLY_ID
    : path.startsWith("/event-ledger") ? ledgers.accepted : path.startsWith("/routines") ? "digest" : path.startsWith("/forks") ? forks.done : t1.id);
  /** Until no turn runs and nothing is written in the Writer's conversations: a read then answers the same twice. */
  const quiet = async (token: string) => {
    let last = "";
    for (let tries = 0; tries < 100; tries += 1) {
      const now = await (await call(OPERATIONS.find(operation => operation.operationId === "listConversations") as Operation, { token })).text();
      if (now === last && !now.includes('"running":true')) return;
      last = now;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  };
  /** A file's bytes to `/uploads`, for this conversation. */
  const upload = (token: string, bytes: Buffer, type: string, init: { query?: string; headers?: Record<string, string> } = {}) => fetch(`${base}/api/v1/uploads${init.query ?? `?conversationId=${encodeURIComponent(main)}&name=cover.png`}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type, "x-forwarded-for": fresh(), ...init.headers }, body: new Uint8Array(bytes),
  });
  let address = 0;
  /** An address nobody else in this file uses: a limit tripped from it trips nothing else. */
  const fresh = () => { address += 1; return `198.18.${Math.floor(address / 250)}.${(address % 250) + 1}`; };
  /** A request for an operation; `{id}` is an agent the caller reaches, or work they may read, unless `id` says which. */
  const call = (operation: Operation, init: { token?: string; query?: string; headers?: Record<string, string>; from?: string; id?: string; messageId?: string; body?: unknown } = {}) =>
    fetch(`${base}/api/v1${operation.path.replace(/\{(id|seq|agentId)\}/, encodeURIComponent(init.id ?? defaultId(operation.path))).replace("{messageId}", encodeURIComponent(init.messageId ?? "not-queued"))}${init.query ?? ""}`, { method: operation.method, headers: {
      "x-forwarded-for": init.from ?? fresh(), ...(init.token !== undefined ? { authorization: `Bearer ${init.token}` } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers,
    }, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  const op = (id: string) => OPERATIONS.find(operation => operation.operationId === id) as Operation;
  /** A page session for `identity` (a sign-in) that signed in `ago` ms ago, signed as the server signs one (session.ts). */
  const { makeSession, sessionKey, SESSION_COOKIE } = await import("../../session.ts");
  const session = (identity: string, ago = 0) => `${SESSION_COOKIE}=${encodeURIComponent(makeSession(identity, sessionKey("t0k"), 0, Math.floor((Date.now() - ago) / 1000)))}`;
  /** Through the door as a phone: PKCE start, the door's entry and callback in one browser, and where the browser is sent back to. */
  const doorCode = async (unionId: string, start: Record<string, unknown> = {}) => {
    const verifier = randomBytes(32).toString("base64url");
    const started = await call(op("startOAuth"), { body: { provider: "ding", codeChallenge: createHash("sha256").update(verifier).digest("base64url"), codeChallengeMethod: "S256", redirectUri: "lumenbox://oauth/callback", state: "app-state", ...start } });
    const { authorizationUrl } = await started.json() as { authorizationUrl: string };
    assert.equal(started.status, 200, authorizationUrl);
    const entry = await fetch(`${base}${new URL(authorizationUrl).pathname}${new URL(authorizationUrl).search}`, { redirect: "manual" });
    assert.equal(entry.status, 302, "the door hands the phone's browser to the vendor");
    const state = new URL(entry.headers.get("location")!).searchParams.get("state")!;
    const back = await fetch(`${base}/auth/ding/callback?state=${state}&code=${unionId}`, { redirect: "manual", headers: { cookie: entry.headers.getSetCookie()[0]!.split(";")[0]! } });
    assert.equal(back.status, 302);
    assert.deepEqual(back.headers.getSetCookie(), [], "a phone's sign-in sets no page session");
    const location = new URL(back.headers.get("location")!);
    return { location, code: location.searchParams.get("code") ?? undefined, verifier, authorizationUrl };
  };
  type SignIn = { status: string; tokens: { deviceId: string; accessToken: string; refreshToken: string; scopes: string[] }; me: { id: string; credential: { kind: string; id: string } } };
  /** A phone signed in for Dee (or `unionId`) through the door: the exchange's answer. */
  const phone = async (unionId = "union-dee"): Promise<SignIn> => {
    const { code, verifier } = await doorCode(unionId);
    const answer = await call(op("exchangeOAuthCode"), { body: { code, codeVerifier: verifier, redirectUri: REDIRECT, deviceName: "Dee's phone", platform: "ios" } });
    const body = await answer.json() as SignIn;
    assert.equal(answer.status, 200, JSON.stringify(body));
    return body;
  };
  /** A pairing code shown on `identity`'s signed-in page, as the QR code holds it. */
  const pairingCode = async (identity = "ding:dee-staff") => {
    const shown = await fetch(`${base}/api/devices/pairing`, { method: "POST", headers: { cookie: session(identity), "content-type": "application/json" }, body: "{}" });
    const body = await shown.json() as { link: string; qrSvg: string; expiresAt: string };
    assert.equal(shown.status, 200, JSON.stringify(body));
    return { ...body, code: new URLSearchParams(new URL(body.link).hash.slice(1)).get("code")! };
  };
  /** A device paired for `identity` with a step-up key (docs/110 §4): its tokens, and how it signs a decision. */
  const keyedPhone = async (identity = "ding:dee-staff") => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const answer = await call(op("pairDevice"), { body: {
      code: (await pairingCode(identity)).code, deviceName: "Dee's keyed phone", platform: "ios", stepUpKeyId: "key-1", stepUpPublicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    } });
    const { tokens } = await answer.json() as { tokens: { deviceId: string; accessToken: string } };
    assert.equal(answer.status, 200);
    const proof = (itemId: string, decision: string, detail = "-") => ({
      keyId: "key-1", signature: sign("sha256", Buffer.from(`lumenbox-step-up/1\n${tokens.deviceId}\n${itemId}\n${decision}\n${detail}`), { key: privateKey, dsaEncoding: "der" }).toString("base64url"),
    });
    return { token: tokens.accessToken, deviceId: tokens.deviceId, proof };
  };
  /** The `seq` of the change record saying `itemId` came to wait on somebody, as the caller is told of it. */
  const inboxSeq = async (token: string, itemId: string): Promise<number> => {
    const changes = await (await call(op("getChanges"), { token, query: "?since=0&limit=1000" })).json() as { items: { seq: number; type: string; id: string; op: string }[] };
    const line = changes.items.find(item => item.type === "inbox" && item.id === itemId && item.op === "upsert");
    assert.ok(line !== undefined, `an inbox change for ${itemId}: ${JSON.stringify(changes.items.filter(item => item.type === "inbox"))}`);
    return line.seq;
  };
  return { base, home, logs, gateway, expired, staleRefresh, reused, questionId, ledgers, forks, keyedPhone, inboxSeq, roster, mint, fresh, call, op, operator, Principals, ids, restart, url: () => base, session, doorCode, phone, pairingCode, main, quiet, upload, model, sandbox, seedReplies };
}

/**
 * What the Writer told Dee in its own conversation with two files (INV-2735), as the host records a Tell: the plan it delivered
 * and notes from its sandbox, each kept as sent under the conversation's name. The id of the notes, what `/attachments/{id}` names.
 */
async function seedSentFiles(home: string, registry: import("../../../agents/registry.ts").AgentRegistry, at: { writer: string; t1: string; plan: { id: string; bytes: Buffer } }) {
  const { HeardRecord } = await import("../../../agents/heard-record.ts");
  const { sentFilesKey, writeSnapshot } = await import("../../../host/task-deliverables.ts");
  const { attachmentIdOf, conversationIdOf } = await import("../conversations.ts");
  const notes = Buffer.from("Notes from the call.\n"), key = sentFilesKey(at.writer, "main"), tasksFile = join(home, "tasks.jsonl"), turnId = "turn-told", when = new Date().toISOString();
  const files = [
    { name: "plan.md", deliverable: { task: at.t1, id: at.plan.id }, sha256: writeSnapshot(tasksFile, key, at.plan.bytes), size: at.plan.bytes.length },
    { name: "notes.txt", path: "/home/box/work/notes.txt", sha256: writeSnapshot(tasksFile, key, notes), size: notes.length },
  ];
  new HeardRecord(join(home, "heard")).said(at.writer, "main", turnId, "The plan, and my notes from the call.", "told", at.t1, files, "tu-told", when);
  registry.appendTranscript(at.writer, { role: "assistant", kind: "blocks", turnId, blocks: [{ type: "tool_use", id: "tu-told", name: "Tell", input: { text: "The plan, and my notes from the call." } }], at: when });
  registry.appendTranscript(at.writer, { role: "user", kind: "results", turnId, blocks: [{ type: "tool_result", tool_use_id: "tu-told", content: "Outcome: ok." }], at: when });
  return attachmentIdOf(conversationIdOf(at.writer, "main"), files[1]!.sha256, "notes.txt");
}

/**
 * The event ledger and the routines' run ledger as the host writes them (INV-2695, INV-2711, INV-2712), before the server reads
 * them: a question in a chat the Writer took to the background (still owed: its run is gone after the restart), an urgent
 * webhook call it answered, an urgent call its paused routine could not take, and a match of PatBot's nobody else may read;
 * the Writer's routine `digest` (two runs, a window whose check found nothing new) and PatBot's `pat-digest`. With `urgent`,
 * the entry the urgent events left under "Needs you", and a routine `stuck` whose windows the paused Writer keeps skipping.
 */
/** Not a real key: a value long enough for the outbound redactor to recognise (secret-scan.ts). */
export const LIST_KEY = "fixture-list-key-0123456789";

async function seedLedgers(home: string, agents: { writer: string; patBot: string }, urgent: boolean) {
  const { EventIntake } = await import("../../../host/event-intake.ts");
  const { routineConversation } = await import("../../../host/routine-session.ts");
  const forks = [{ id: "pw-contract", agentId: agents.writer, parent: "feishu-oc_news", child: "fork/pw-contract", status: "running" }];
  const intake = new EventIntake({
    path: join(home, "events.jsonl"), bus: { supersede: () => [], isActive: () => false, personTurnsOf: () => [] }, forks: () => forks, settleIn: async () => {},
    readTranscript: () => [], replyFor: () => "", parked: () => false, toChat: async () => ({ delivered: true }), toPeople: async () => ({ delivered: true }), localeOf: () => "en", nameOf: () => "Writer",
  });
  await intake.answer({ agentId: agents.writer, conversation: "feishu-oc_news", replyTo: "feishu:oc_news", subject: "Can you count this month's new subscribers?", messageId: "m-contract" }, async () => {
    intake.forkEvent({ event: "fork.spawned", id: "pw-contract", causes: [{ id: "m-contract" }] }, forks[0]!);
    return "On it.";
  });
  const alert = { source: "webhook" as const, agentId: agents.writer, conversation: routineConversation("disk-alert"), routine: { slug: "disk-alert", name: "Disk alert" }, urgency: "urgent" as const };
  intake.take({ ...alert, subject: "db-1 disk at 97%" }, Promise.resolve());
  intake.take({ ...alert, subject: "db-1 disk at 99%", refused: { code: "member_paused", text: "Writer is paused", by: "Ann", since: new Date(Date.now() - 60_000).toISOString() } });
  intake.take({ source: "listener", agentId: agents.patBot, subject: "Pat's private match", conversation: "main" });
  await new Promise(resolve => setTimeout(resolve, 20));
  const [accepted, answered, refused, pat] = intake.list().map(event => event.id) as [string, string, string, string];
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const runs = [
    { slug: "monthly digest", at: at(150), event: "started", agent: agents.writer, conversation: routineConversation("monthly digest") },
    { slug: "monthly digest", at: at(149), event: "finished", agent: agents.writer, result: "done", ms: 1_000 },
    { slug: "digest", at: at(120), event: "started", agent: agents.writer, conversation: routineConversation("digest"), deliver: "feishu:oc_news" },
    { slug: "digest", at: at(119), event: "finished", agent: agents.writer, result: "done", ms: 42_000, tokens: 900, said: "12 new subscribers this week." },
    { slug: "digest", at: at(60), event: "unchanged", agent: agents.writer, reason: "its check found nothing new: no new sign-ups" },
    { slug: "digest", at: at(30), event: "started", agent: agents.writer, conversation: routineConversation("digest"), manual: true, check: "changed", checkSaid: `2 new sign-ups, list key ${LIST_KEY}` },
    { slug: "digest", at: at(29), event: "finished", agent: agents.writer, result: "failed", ms: 5_000, code: "turn_failed", reason: "the mailing list API answered 500" },
    { slug: "pat-digest", at: at(50), event: "started", agent: agents.patBot, conversation: routineConversation("pat-digest") },
    { slug: "pat-digest", at: at(49), event: "finished", agent: agents.patBot, result: "done", ms: 1_000 },
    ...(urgent ? [
      { slug: "stuck", at: at(20), event: "skipped", agent: agents.writer, code: "member_paused", reason: "Writer is paused", by: "Ann" },
      { slug: "stuck", at: at(10), event: "skipped", agent: agents.writer, code: "member_paused", reason: "Writer is paused", by: "Ann" },
    ] : []),
  ];
  writeFileSync(join(home, "schedules.jsonl"), `${runs.map(line => JSON.stringify(line)).join("\n")}\n`);
  // A held value the check's own line repeats: what the API answers with is scrubbed of it (INV-2795). Granted to nobody, so it is in nobody's way.
  const { Vault } = await import("../../../host/vault.ts");
  new Vault(join(home, "vault.json"), join(home, "vault-audit.jsonl")).setSecret({ id: "LIST_KEY", value: LIST_KEY, grants: [] });
  if (urgent) {
    const { ExceptionLedger, noteUrgentEvent } = await import("../../../host/exceptions.ts");
    noteUrgentEvent(new ExceptionLedger(join(home, "exceptions.jsonl")), alert, "Disk alert (Writer) could not take an urgent event: db-1 disk at 99%");
  }
  return { accepted, answered, refused, pat };
}

/**
 * The Writer's background runs from its own conversation, as the fork ledger's history keeps them (INV-2710), before the server reads
 * it: one sent for the plan that reported done, one for the plan waiting on the outside approval `ap-reach` it asked for, one stopped
 * already, one still running with no turn the host can stop (no sandbox job, no live turn), and PatBot's, nobody else's to read.
 */
async function seedForks(home: string, agents: { writer: string; patBot: string; t1: string }) {
  const { ForkEvents } = await import("../../../host/fork-events.ts");
  const forks = new ForkEvents(join(home, "fork-events.jsonl"));
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
  const sent = (id: string, child: string, minutesAgo: number, more: Partial<Parameters<typeof forks.spawned>[0]> = {}, agentId = agents.writer) =>
    forks.spawned({ id, agentId, parent: "main", child, brief: `look into ${child}`, ...more }, at(minutesAgo));
  sent("pw-figures", "fork/main-figures", 30, {
    title: "Last month's subscribers", brief: "count last month's new subscribers", taskId: agents.t1, mode: "explore", scope: "Read the mailing list's export",
    doNotTouch: ["the list itself"], doneWhen: "The month's total is known", forwardedRequest: "How many people subscribed last month?",
  });
  forks.started(agents.writer, "fork/main-figures", at(29), "model-a");
  forks.reported("pw-figures", "done", undefined, at(25));
  sent("pw-post", "fork/main-post", 20, { title: "Post the issue", taskId: agents.t1, mode: "execute" });
  forks.started(agents.writer, "fork/main-post", at(19));
  forks.waiting(agents.writer, "fork/main-post", "post the issue to the newsletter list", "ap-reach", at(18));
  sent("pw-stopped", "fork/main-stopped", 15);
  forks.cancelled("pw-stopped", "not needed any more", at(14));
  sent("pw-loose", "fork/main-loose", 10);
  sent("pw-pat", "fork/main-pat", 5, {}, agents.patBot);
  return { done: "pw-figures", waiting: "pw-post", stopped: "pw-stopped", loose: "pw-loose", pat: "pw-pat", conversation: conversationIdOf(agents.writer, "fork/main-figures") };
}

/** A body each operation that takes one accepts as well-formed (what it then finds in it is another matter). */
export const VERIFIER = "v".repeat(43);
/** The app's own address every sign-in in these tests starts with, and so must finish with (RFC 6749 §4.1.3). */
export const REDIRECT = "lumenbox://oauth/callback";
/** The https app link the contract world registers (AGENTBOX_APP_REDIRECTS, docs/110 §4.4). */
export const APP_LINK = "https://app.example.test/auth/callback";
export const WELL_FORMED: Record<string, Record<string, unknown>> = {
  recoverInboxReply: { action: "discard", recoveryToken: "0".repeat(64) },
  startOAuth: { provider: "ding", codeChallenge: createHash("sha256").update(VERIFIER).digest("base64url"), codeChallengeMethod: "S256", redirectUri: "lumenbox://oauth/callback", state: "s" },
  exchangeOAuthCode: { code: "no-such-code", codeVerifier: VERIFIER, redirectUri: "lumenbox://oauth/callback", deviceName: "Phone", platform: "ios" },
  checkJoinRequest: { waitToken: "no-such-wait", deviceName: "Phone", platform: "ios" },
  describePairingCode: { code: "no-such-code" },
  pairDevice: { code: "no-such-code", deviceName: "Phone", platform: "ios" },
  refreshDeviceToken: { refreshToken: `lbxr_${"0".repeat(64)}` },
  decideApproval: { decision: "deny", reason: "no" },
  answerInboxItem: { action: "reject", reason: "no" },
  decideWork: { decision: "keep-open", note: "no" },
  exportMessages: { messageIds: ["missing"] },
  startSidechat: { clientMessageId: "contract-side-0001", text: "hello", sidePoint: "0".repeat(32) },
  sendMessage: { clientMessageId: "contract-message-0001", text: "hello" },
  sendCardAction: { clientMessageId: "contract-press-0001", surfaceId: "no-such-card", action: "go" },
  issueDesktopTicket: { mode: "view" },
  desktopClipboard: { text: "Text from the phone", paste: true },
  setDevicePush: { pushToken: `LumenPushToken[${"A".repeat(22)}]`, connId: "conn_contract" },
  cancelFork: { reason: "no longer needed" },
  startConversation: { clientMessageId: "contract-start-0001", agentId: "no-such-agent", text: "hello" },
  updateRoutine: { enabled: true },
  pauseAgent: { reason: "too many messages" },
  resumeAgent: {},
  allowInboxItems: { items: [{ id: "approval:no-such", fingerprint: "fp-no-such" }] },
};
/** An image's first bytes: what `/uploads` checks an image by. */
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

export type Box = Awaited<ReturnType<typeof server>>;
/** Each operation that changes something, made to answer 200 on a real server (`token`: Dee's personal token with every scope). */
export const SUCCEED: Record<string, (box: Box, token: string) => Promise<Response>> = {
  recoverInboxReply: async (box, token) => {
    const get = await box.call(box.op("getInboxReply"), { token, id: REPLY_ID });
    const { recoveryToken, canDiscard } = await get.json() as { recoveryToken: string; canDiscard: boolean };
    assert.equal(get.status, 200);
    assert.equal(canDiscard, true);
    return box.call(box.op("recoverInboxReply"), { token, id: REPLY_ID, body: { action: "discard", recoveryToken },
      headers: { "idempotency-key": "fixture-discard-1" } });
  },
  startOAuth: box => box.call(box.op("startOAuth"), { body: WELL_FORMED.startOAuth }),
  exchangeOAuthCode: async box => {
    const { code, verifier } = await box.doorCode("union-dee");
    return box.call(box.op("exchangeOAuthCode"), { body: { code, codeVerifier: verifier, redirectUri: REDIRECT, deviceName: "Dee's phone", platform: "android" } });
  },
  // Bob asks from his phone, an Admin lets him in, and the phone's next check is the end of his sign-in.
  checkJoinRequest: async box => {
    const { code, verifier } = await box.doorCode("union-bob"), phone = { deviceName: "Bob's phone", platform: "ios" };
    const asked = await (await box.call(box.op("exchangeOAuthCode"), { body: { code, codeVerifier: verifier, redirectUri: REDIRECT, ...phone } })).json() as { wait: { token: string } };
    new box.Principals().save([...box.roster, { id: "bob", name: "Bob", role: "driver", identities: ["ding:bob-staff"] }]);
    try { return await box.call(box.op("checkJoinRequest"), { body: { waitToken: asked.wait.token, ...phone } }); } finally { new box.Principals().save(box.roster); }
  },
  describePairingCode: async box => box.call(box.op("describePairingCode"), { body: { code: (await box.pairingCode()).code } }),
  pairDevice: async box => box.call(box.op("pairDevice"), { body: { code: (await box.pairingCode()).code, deviceName: "Dee's tablet", platform: "ios" } }),
  refreshDeviceToken: async box => box.call(box.op("refreshDeviceToken"), { body: { refreshToken: (await box.phone()).tokens.refreshToken } }),
  signOutDevice: async box => box.call(box.op("signOutDevice"), { token: (await box.phone()).tokens.accessToken }),
  deleteDevice: async (box, token) => box.call(box.op("deleteDevice"), { token, id: (await box.phone()).tokens.deviceId }),
  decideApproval: (box, token) => box.call(box.op("decideApproval"), { token, id: "ap-self", body: { decision: "deny", reason: "not now" } }),
  answerInboxItem: (box, token) => box.call(box.op("answerInboxItem"), { token, id: `question:${box.questionId}`, body: { action: "answer", text: "The blue one." } }),
  decideWork: (box, token) => box.call(box.op("decideWork"), { token, body: { decision: "keep-open", note: "Not yet: the photographs are missing." } }),
  exportMessages: async box => {
    const token = (await box.phone()).tokens.accessToken;
    const { items } = await (await box.call(box.op("listMessages"), { token })).json() as { items: { id: string; kind: string }[] };
    return box.call(box.op("exportMessages"), { token, body: { messageIds: [items.find(row => row.kind === "agent")!.id] } });
  },
  startSidechat: async (box, token) => {
    const { items } = await (await box.call(box.op("listMessages"), { token })).json() as { items: { sidePoint?: string }[] };
    const sidePoint = items.find(item => item.sidePoint)?.sidePoint;
    return box.call(box.op("startSidechat"), { token, body: { ...WELL_FORMED.startSidechat, sidePoint } });
  },
  sendMessage: (box, token) => box.call(box.op("sendMessage"), { token, body: { clientMessageId: "contract-sent-0001", text: "Please check the cover." } }),
  sendNow: async (box, token) => {
    await (await box.call(box.op("sendMessage"), { token, body: { clientMessageId: "contract-hold-0001", text: "Hold the draft." } })).body?.cancel();
    for (let tries = 0; tries < 100 && !box.model.requests.some(request => request.last.includes("Hold the draft.")); tries += 1) await new Promise(resolve => setTimeout(resolve, 25));
    const queued = await box.call(box.op("sendMessage"), { token, body: { clientMessageId: "contract-steer-0001", text: "Check the date, too." } });
    const { messageId } = await queued.json() as { messageId: string };
    assert.equal(queued.status, 200);
    return box.call(box.op("sendNow"), { token, messageId });
  },
  // A card drawn in a turn still open (the scripted model holds it): its press reaches that work.
  sendCardAction: async (box, token) => {
    await (await box.call(box.op("sendMessage"), { token, body: { clientMessageId: "contract-draw-0001", text: "Draw a card." } })).body?.cancel();
    for (let tries = 0; tries < 100 && !box.model.requests.some(request => /"tu-card"/.test(request.last)); tries += 1) await new Promise(resolve => setTimeout(resolve, 50));
    const pressed = await box.call(box.op("sendCardAction"), { token, body: { clientMessageId: "contract-press-0002", surfaceId: "pick", action: "pick", contextJson: "{\"choice\":\"blue\"}" } });
    box.model.release();
    return pressed;
  },
  stopTurn: (box, token) => box.call(box.op("stopTurn"), { token }),
  markConversationRead: (box, token) => box.call(box.op("markConversationRead"), { token }),
  uploadFile: (box, token) => box.upload(token, PNG, "image/png"),
  issueDesktopTicket: (box, token) => box.call(box.op("issueDesktopTicket"), { token, body: WELL_FORMED.issueDesktopTicket }),
  desktopClipboard: (box, token) => box.call(box.op("desktopClipboard"), { token, body: WELL_FORMED.desktopClipboard }),
  // Only a device is woken: a phone signed in for the purpose.
  setDevicePush: async box => box.call(box.op("setDevicePush"), { token: (await box.phone()).tokens.accessToken, body: { ...WELL_FORMED.setDevicePush, level: "needs-you-and-completions", quietFrom: "22:00", quietUntil: "07:00", timeZone: "Asia/Shanghai" } }),
  clearDevicePush: async box => box.call(box.op("clearDevicePush"), { token: (await box.phone()).tokens.accessToken }),
  testDevicePush: async box => box.call(box.op("testDevicePush"), { token: await wokenPhone(box) }),
  // A run stopped already: the stop answers the same, and stops nothing twice (a live run's stop: forks.test.ts).
  cancelFork: (box, token) => box.call(box.op("cancelFork"), { token, id: box.forks.stopped, body: WELL_FORMED.cancelFork }),
  // Shared from a chat app: a page and two forwarded messages, before the person's words.
  startConversation: (box, token) => box.call(box.op("startConversation"), { token, body: {
    clientMessageId: "contract-start-0002", agentId: box.ids.writer, text: "What do they want from us?",
    forwardedContext: { sourceApp: "DingTalk", title: "Cover options", url: "https://example.com/covers", records: [{ from: "Kim", at: "09:12", text: "Red or blue?" }, { from: "Lee", text: "Blue." }] },
  } }),
  updateRoutine: (box, token) => box.call(box.op("updateRoutine"), { token, body: { enabled: false } }),
  // Ann, an Admin, pauses the agent hidden from listings and resumes it from her phone, signing the resume (INV-2535).
  pauseAgent: async box => box.call(box.op("pauseAgent"), { token: (await box.mint({ principalId: "ann", label: "ann", scopes: SCOPE_NAMES })).token, id: box.ids.hidden, body: WELL_FORMED.pauseAgent }),
  resumeAgent: async box => {
    await (await SUCCEED.pauseAgent!(box, "")).body?.cancel();
    const phone = await box.keyedPhone("ding:ann-staff");
    return box.call(box.op("resumeAgent"), { token: phone.token, id: box.ids.hidden, body: { stepUp: phone.proof(box.ids.hidden, "resume") } });
  },
  // Dee names two approvals: one she answered already, one that needs a step-up — each refused on its own, nothing allowed.
  allowInboxItems: (box, token) => box.call(box.op("allowInboxItems"), { token, body: { items: [{ id: "approval:ap-self", fingerprint: "fp-ap-self" }, { id: "approval:ap-reach", fingerprint: "fp-ap-reach" }] } }),
};

/** A phone signed in for Dee that asked to be woken: its access token. */
export async function wokenPhone(box: Box): Promise<string> {
  const token = (await box.phone()).tokens.accessToken;
  const asked = await box.call(box.op("setDevicePush"), { token, body: WELL_FORMED.setDevicePush });
  assert.equal(asked.status, 200, await asked.text());
  return token;
}

/**
 * Keeps a real answer for the contract package's examples (scripts/contract-package.mjs `--capture`, INV-2217): only when
 * `AGENTBOX_TEST_CONTRACT_CAPTURE` names a directory, the first answer of each operation and of each error code, and the first event of
 * each kind on a stream, as sent.
 */
export function capture(kind: "response" | "error" | "event", name: string, body: unknown): void {
  const dir = process.env.AGENTBOX_TEST_CONTRACT_CAPTURE;
  if (dir === undefined || dir === "") return;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${kind}--${name}.json`);
  if (!existsSync(path)) writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`);
}

/** An error answer is the documented shape, with the code asked for and the request id of its header. */
export async function assertRefusal(answer: Response, code: ApiErrorCode, what: string): Promise<Record<string, unknown>> {
  const body = await answer.json() as Record<string, unknown>;
  assert.equal(answer.status, ERRORS[code].status, `${what}: ${JSON.stringify(body)}`);
  assert.equal(body.code, code, what);
  assert.deepEqual(problemsOf(body, SCHEMAS.Error as Schema), [], what);
  assert.equal(body.requestId, answer.headers.get("x-request-id"), `${what}: the body names the request its header names`);
  capture("error", code, body);
  return body;
}
