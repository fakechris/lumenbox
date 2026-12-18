import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { connect as netConnect, type AddressInfo } from "node:net";
import { join } from "node:path";
import type { DialTarget, OutboundDeps } from "../egress/outbound.ts";
import { OutboxSender } from "../channels/outbox-sender.ts";
import { attentionFor } from "../host/attention.ts";
import { ExceptionLedger, noteRoutineEnd, noteRoutineHelp } from "../host/exceptions.ts";
import { channelConditions, exceptionCondition, helpEvent, helpEventProblems, verifyHelpEvent } from "../host/help-events.ts";
import { NotifyTargets, ORG_SCOPE } from "../host/notify-targets.ts";
import { Outbox } from "../host/outbox.ts";
import { noteDelivery } from "./exception-routes.ts";
import { helpWebhook, oncePerWebhook } from "./help-webhook.ts";
import { type HelpWebhookRouteDeps, helpWebhookRoute } from "./help-webhook-routes.ts";
import { startHelpWebhook, watchedConditions } from "./help-webhook-wiring.ts";
import type { TurnEvent } from "../host/turn-events.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();
/** Real sockets to a local receiver: a few short waits let each request and its answer finish. */
const settle = async () => { for (let n = 0; n < 40; n++) await new Promise<void>(resolve => setTimeout(resolve, 3)); };
const servers: Server[] = [];
after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } });

/**
 * A receiver on this machine, reached the way the host reaches any address: through the guarded request, whose lookup
 * is answered here and whose socket to the judged address is pointed at the receiver. Every dialled target is recorded.
 */
async function receiver(answer: () => number, lookup: (host: string) => Promise<readonly string[]>) {
  const received: { url: string; headers: Headers; body: string }[] = [];
  const dialled: DialTarget[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
      received.push({ url: `https://${req.headers.host}${req.url}`, headers, body });
      res.statusCode = answer();
      res.end();
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const outbound: OutboundDeps = {
    lookup,
    dial: target => {
      dialled.push(target);
      const socket = netConnect(port, "127.0.0.1");
      socket.once("connect", () => socket.emit("secureConnect")); // the TLS handshake is the network's; the bytes after it are what is tested
      return socket;
    },
  };
  return { received, dialled, outbound };
}
const START = Date.parse("2026-12-11T09:00:00.000Z");
let tick = 0;
/** A clock that moves a second each read: a new window after a resolution is a new episode, as it is in time. */
const NOW_FN = () => new Date(START + 1000 * tick++);

/** The host's real ledger, outbox and sender, a receiver that answers what `answer` says, and no clock or network. */
async function world(answer: () => number = () => 204, options: { enabled?: boolean; lookup?: (host: string) => Promise<readonly string[]>; statePath?: string; dir?: string } = {}) {
  const dir = options.dir ?? tempDir("help-webhook-");
  const ledger = new ExceptionLedger(join(dir, "exceptions.jsonl"), { now: NOW_FN });

  const outbox = new Outbox(join(dir, "outbox.jsonl"), NOW_FN);
  const targets = new NotifyTargets(join(dir, "notify-webhook.json"), NOW_FN);
  const { received, dialled, outbound } = await receiver(answer, options.lookup ?? (async () => ["93.184.216.34"]));
  const waits: number[] = [];
  const sender = new OutboxSender(outbox, () => {}, async ms => { waits.push(ms); }, NOW_FN, (event, detail) => noteDelivery(ledger, event, detail, () => undefined));
  const hook = helpWebhook({ ledger, targets, sender, outbox, enabled: () => options.enabled ?? true, nameOf: id => (id === "ada" ? "Ada" : id), origin: () => "https://team.example/",
    log: () => {}, now: NOW_FN, outbound, ...(options.statePath !== undefined ? { statePath: options.statePath } : {}) });
  return { dialled, outbound, waits, dir, ledger, outbox, targets, received, sender, hook, events: () => received.map(request => JSON.parse(request.body) as Record<string, unknown>) };
}

test("a routine that ends needing a person reaches the receiver once, signed, and its resolution follows (INV-3000)", async () => {
  const w = await world();
  const { secret } = w.targets.set(ORG_SCOPE, "https://hooks.example/lumenbox") as { ok: true; secret: string };
  noteRoutineHelp(w.ledger, "daily", "ada", "credential", "chris");
  noteRoutineHelp(w.ledger, "daily", "ada", "credential", "chris"); // the same window: counted, not sent again
  await settle();
  assert.equal(w.received.length, 1);
  const [first] = w.received;
  const event = JSON.parse(first!.body) as Record<string, unknown>;
  assert.deepEqual(helpEventProblems(event), []);
  assert.equal(event.type, "run.needs_human");
  assert.deepEqual(event.agent, { id: "ada", name: "Ada" });
  assert.deepEqual(event.routine, { slug: "daily" });
  assert.equal(event.link, "https://team.example/?view=inbox");
  assert.doesNotMatch(first!.body, /Missing credentials|Settings → Team/, "no free text beyond the schema's own sentence");
  assert.equal(first!.headers.get("Idempotency-Key"), event.eventId);
  const timestamp = first!.headers.get("X-Lumenbox-Timestamp")!;
  assert.ok(verifyHelpEvent(secret, timestamp, first!.body, first!.headers.get("X-Lumenbox-Signature")!));
  assert.equal(verifyHelpEvent(secret, timestamp, first!.body.replace("Ada", "Eve"), first!.headers.get("X-Lumenbox-Signature")!), false, "a changed body fails");

  noteRoutineEnd(w.ledger, "daily", "ada", "done", undefined);
  await settle();
  assert.equal(w.received.length, 2);
  const resolved = w.events()[1]!;
  assert.equal(resolved.type, "run.needs_human.resolved");
  assert.equal(resolved.subject, event.subject);
  assert.notEqual(resolved.eventId, event.eventId);
  assert.deepEqual(helpEventProblems(resolved), []);

  noteRoutineHelp(w.ledger, "daily", "ada", "credential", "chris"); // a new window after the resolution is a new event
  await settle();
  assert.equal(w.received.length, 3);
  assert.notEqual(w.events()[2]!.eventId, event.eventId);
});

test("blocked, unreported and failed runs and a chat that cannot be reached are their own event types; a turn failing is not", async () => {
  const w = await world();
  w.targets.set(ORG_SCOPE, "https://hooks.example/");
  noteRoutineEnd(w.ledger, "a", "ada", "blocked", "model words that must not leave");
  noteRoutineEnd(w.ledger, "b", "ada", "unreported", undefined);
  noteRoutineEnd(w.ledger, "c", "ada", "failed", "a tool's output");
  noteDelivery(w.ledger, "failed", { chatKey: "feishu:oc_1", error: "timeout" }, () => undefined); // one missed try is not news
  w.hook.observe("channels", channelConditions([{ chatKey: "feishu:oc_1", at: "2026-12-11T08:00:00.000Z" }, { chatKey: "webhook:org", at: "2026-12-11T08:00:00.000Z" }]));
  w.ledger.failed({ kind: "turn", agent: "ada", conversation: "c1", subject: "c1", reason: "provider down" });
  await settle();
  assert.deepEqual(w.events().map(event => event.type), ["run.blocked", "run.unreported", "run.failed", "channel.down"]);
  for (const event of w.events()) assert.deepEqual(helpEventProblems(event), []);
  assert.doesNotMatch(w.received.map(request => request.body).join(""), /model words|tool's output|timeout|oc_1/);
});

test("the same event delivered twice keeps its id; a person's dismissal is sent as the resolution", async () => {
  const w = await world();
  w.targets.set(ORG_SCOPE, "https://hooks.example/");
  noteRoutineEnd(w.ledger, "a", "ada", "failed", undefined);
  await settle();
  const entry = w.ledger.list()[0]!;
  const condition = exceptionCondition(entry)!;
  const ctx = { nameOf: (id: string) => (id === "ada" ? "Ada" : id), origin: "https://team.example/" };
  assert.equal(helpEvent(condition, "open", "2026-12-11T10:00:00.000Z", ctx).eventId, w.events()[0]!.eventId, "rebuilt later, the same id");
  assert.equal(JSON.stringify(helpEvent(condition, "open", "2026-12-12T10:00:00.000Z", ctx)), w.received[0]!.body, "and the same body");
  w.ledger.dismiss(entry.id, "chris");
  await settle();
  const [opened, closed] = w.events();
  assert.equal(closed!.type, "run.failed.resolved");
  assert.equal(closed!.resolution, "dismissed");
  assert.equal(opened!.subject, closed!.subject);
});

test("a receiver answering 429 is retried with backoff to the limit, said once under Needs you, and cleared when it answers again", async () => {
  let status = 429;
  const w = await world(() => status);
  w.targets.set(ORG_SCOPE, "https://hooks.example/");
  noteRoutineEnd(w.ledger, "a", "ada", "failed", undefined);
  noteRoutineEnd(w.ledger, "b", "ada", "failed", undefined);
  await settle();
  assert.equal(w.received.length, 6, "three tries each, the outbox's limit");
  assert.deepEqual(w.waits, [5_000, 10_000, 5_000, 10_000], "backing off between tries");
  const problems = w.outbox.problems();
  assert.equal(problems.length, 2);
  assert.equal(oncePerWebhook(problems).length, 1, "one line under Needs you however many events wait");
  const needs = attentionFor({ all: true, identities: [], tasks: [], questions: [], approvals: [], undeliverable: oncePerWebhook(problems) } as unknown as Parameters<typeof attentionFor>[0]);
  assert.equal([...needs.mine, ...needs.unread].filter(item => item.kind === "undeliverable").length, 1);
  const issue = w.ledger.list().find(entry => entry.kind === "delivery");
  assert.equal(issue?.subject, "webhook:org");
  assert.equal(issue?.resolvedAt, undefined);
  assert.equal(w.events().filter(event => event.type === "channel.down").length, 0, "the failing webhook is not told about itself");

  status = 204;
  noteRoutineEnd(w.ledger, "c", "ada", "failed", undefined);
  await settle();
  assert.equal(w.outbox.pending().length, 0, "the backlog went once the receiver answered");
  assert.ok(w.ledger.list().find(entry => entry.kind === "delivery")?.resolvedAt);
  assert.deepEqual(new Set(w.received.slice(6).map(request => (JSON.parse(request.body) as { routine: { slug: string } }).routine.slug)), new Set(["a", "b", "c"]));
});

test("what was still on its way when the host stopped goes after a restart, through the same door", async () => {
  let status = 429;
  const w = await world(() => status);
  w.targets.set(ORG_SCOPE, "https://hooks.example/");
  const stalled = new OutboxSender(w.outbox, () => {}, () => new Promise<void>(() => {}), NOW_FN);
  const before = helpWebhook({ ledger: w.ledger, targets: w.targets, sender: stalled, outbox: w.outbox, enabled: () => true, nameOf: id => id, log: () => {}, now: NOW_FN, outbound: w.outbound });
  w.hook.stop();
  noteRoutineEnd(w.ledger, "a", "ada", "failed", undefined);
  await settle();
  before.stop();
  assert.equal(w.outbox.pending().length, 1, "the receipt survives the process");
  status = 204;
  const resumed = await new OutboxSender(w.outbox, () => {}, async () => {}, NOW_FN).resume(chatKey => w.hook.door(chatKey));
  await settle();
  assert.equal(resumed, 1);
  assert.equal(w.events().at(-1)?.type, "run.failed");
  assert.equal(w.outbox.pending().length, 0);
});

test("a private or metadata address is refused before any request, and counts as the webhook failing", async () => {
  const w = await world(() => 204, { lookup: async () => ["10.0.0.7"] });
  w.targets.set(ORG_SCOPE, "https://intranet.example/");
  noteRoutineEnd(w.ledger, "a", "ada", "failed", undefined);
  await settle();
  assert.equal(w.received.length + w.dialled.length, 0);
  assert.match(w.outbox.pending()[0]?.lastError ?? "", /10\.0\.0\.7/);
  assert.match(w.targets.set(ORG_SCOPE, "http://hooks.example/").ok ? "" : "refused", /refused/, "HTTPS only");
});

test("an agent's own address takes its events; a rotation makes the old secret fail; no target or a personal install sends nothing", async () => {
  const w = await world();
  const org = (w.targets.set(ORG_SCOPE, "https://org.example/") as { secret: string }).secret;
  const own = (w.targets.set("ada", "https://ada.example/") as { secret: string }).secret;
  noteRoutineEnd(w.ledger, "a", "ada", "failed", undefined);
  noteRoutineEnd(w.ledger, "a", "bob", "failed", undefined);
  await settle();
  assert.deepEqual(w.received.map(request => request.url), ["https://ada.example/", "https://org.example/"]);
  assert.ok(verifyHelpEvent(own, w.received[0]!.headers.get("X-Lumenbox-Timestamp")!, w.received[0]!.body, w.received[0]!.headers.get("X-Lumenbox-Signature")!));
  const rotated = w.targets.rotate(ORG_SCOPE)!;
  assert.notEqual(rotated, org);
  await w.hook.test(ORG_SCOPE);
  const last = w.received.at(-1)!;
  assert.equal(JSON.parse(last.body).type, "webhook.test");
  assert.equal(verifyHelpEvent(org, last.headers.get("X-Lumenbox-Timestamp")!, last.body, last.headers.get("X-Lumenbox-Signature")!), false);
  assert.ok(verifyHelpEvent(rotated, last.headers.get("X-Lumenbox-Timestamp")!, last.body, last.headers.get("X-Lumenbox-Signature")!));
  assert.deepEqual(w.hook.deliveries().map(row => [row.type, row.status]).slice(0, 1), [["webhook.test", "sent"]]);

  const personal = await world(() => 204, { enabled: false });
  personal.targets.set(ORG_SCOPE, "https://org.example/");
  noteRoutineEnd(personal.ledger, "a", "ada", "failed", undefined);
  const none = await world();
  noteRoutineEnd(none.ledger, "a", "ada", "failed", undefined);
  await settle();
  assert.equal(personal.received.length + none.received.length, 0);
  assert.equal(none.outbox.entries().length, 0, "nothing configured: nothing queued");
});

test("conditions the host watches open once, resolve when gone, and a declared one is told once until cleared", async () => {
  const w = await world();
  w.targets.set(ORG_SCOPE, "https://hooks.example/");
  const waiting = { key: "approval:a1", kind: "approval.waiting" as const, since: new Date(START).toISOString(), agent: "ada", approval: "a1" };
  w.hook.observe("approvals", [waiting]);
  w.hook.observe("approvals", [waiting]);
  w.hook.observe("approvals", []);
  w.hook.declare("spend", { key: "spend:ada:2026-12-11", kind: "spend.alert", since: new Date(START).toISOString(), agent: "ada" });
  w.hook.declare("spend", { key: "spend:ada:2026-12-11", kind: "spend.alert", since: new Date(START).toISOString(), agent: "ada" });
  w.hook.declare("stuck", { key: "stuck:ada:1", kind: "agent.stuck", since: new Date(START).toISOString(), agent: "ada" });
  w.hook.clear("stuck", condition => condition.agent === "ada");
  await settle();
  assert.deepEqual(w.events().map(event => event.type), ["approval.waiting", "approval.waiting.resolved", "spend.alert", "agent.stuck", "agent.stuck.resolved"]);
  assert.deepEqual(w.events()[0]!.approval, { id: "a1" });
  for (const event of w.events()) assert.deepEqual(helpEventProblems(event), []);
});

test("an approval is news after fifteen minutes, a stopped chain while it is stopped; a stuck turn until the agent's next turn", async () => {
  const at = new Date("2026-12-11T09:00:00.000Z");
  const approvals = [{ id: "a1", agentId: "ada", requestedAt: "2026-12-11T08:50:00.000Z" }, { id: "a2", agentId: "ada", requestedAt: "2026-12-11T08:40:00.000Z" }];
  const chains = [{ fromId: "ada", fromName: "Ada", toId: "bob", toName: "Bob", hops: 8, at: "2026-12-11T08:59:00.000Z" }];
  const seen = watchedConditions({ approvals: () => approvals, chains: () => chains }, at);
  assert.deepEqual(seen.approvals.map(condition => [condition.approval, condition.since]), [["a2", "2026-12-11T08:55:00.000Z"]]);
  assert.deepEqual(seen.chains.map(condition => [condition.kind, condition.agent]), [["agent.stuck", "bob"]]);

  const dir = tempDir("help-wiring-");
  const received: string[] = [];
  const outbox = new Outbox(join(dir, "outbox.jsonl"), NOW_FN);
  const turns = new Set<(event: TurnEvent) => void>();
  const help = startHelpWebhook({ home: dir, envUrl: "https://hooks.example/from-env", origin: () => undefined, outbox, enabled: () => true, turns, chatDoor: () => undefined, log: () => {}, now: () => at,
    host: { exceptions: new ExceptionLedger(join(dir, "exceptions.jsonl")), policy: { pending: () => approvals }, bus: { pausedChains: () => [] } },
    registry: { tryGet: () => ({ profile: { name: "Ada" } }) },
    sender: new OutboxSender(outbox, () => {}, async () => {}, NOW_FN) });
  help.stop();
  assert.equal(help.targets.byScope(ORG_SCOPE)?.url, "https://hooks.example/from-env", "the first webhook's setting becomes the organisation's address");
  const live = startHelpWebhook({ home: dir, origin: () => undefined, outbox, enabled: () => true, turns, chatDoor: () => undefined, log: () => {}, now: () => at,
    host: { exceptions: new ExceptionLedger(join(dir, "exceptions.jsonl")), policy: { pending: () => approvals }, bus: { pausedChains: () => [] } },
    registry: { tryGet: () => ({ profile: { name: "Ada" } }) },
    sender: { send: async input => { received.push((JSON.parse(input.text) as { type: string }).type); return { delivered: true }; }, retry: async () => {} } });
  const door = live.door("webhook:org")!;
  assert.ok(door);
  live.hook.observe("approvals", seen.approvals);
  for (const listener of turns) listener({ type: "stuck", agentId: "ada", reason: "loop" } as TurnEvent);
  for (const listener of turns) listener({ type: "stuck", agentId: "ada", reason: "loop" } as TurnEvent);
  for (const listener of turns) listener({ type: "round", agentId: "ada", round: 1 } as TurnEvent);
  await settle();
  assert.deepEqual(received, ["approval.waiting", "agent.stuck", "agent.stuck.resolved"]);
  live.stop();
});

test("an organisation's spend line crossed is one event with two outputs, one admin chat line and one webhook delivery, resolved when its window ends (INV-3002)", async () => {
  const { SpendLimits } = await import("../host/spend-limits.ts");
  let at = new Date("2026-12-11T09:00:00.000Z");
  const dir = tempDir("help-spend-");
  const received: string[] = [], adminLines: string[] = [], separate: string[] = [];
  const outbox = new Outbox(join(dir, "outbox.jsonl"), NOW_FN);
  const live = startHelpWebhook({ home: dir, envUrl: "https://hooks.example/", origin: () => undefined, outbox, enabled: () => true, turns: new Set(), chatDoor: () => undefined, log: () => {}, now: () => at,
    host: { exceptions: new ExceptionLedger(join(dir, "exceptions.jsonl")), policy: { pending: () => [] }, bus: { pausedChains: () => [] } },
    registry: { tryGet: () => ({ profile: { name: "Ada" } }) },
    sender: { send: async input => { received.push((JSON.parse(input.text) as { type: string }).type); return { delivered: true }; }, retry: async () => {} } });
  const lines = new SpendLimits({ ...live.spendPath(text => adminLines.push(text)), alertsOnly: () => true, ledger: () => [], rates: () => ({ m: { inputPerM: 1_000, outputPerM: 1_000 } }),
    nameOf: id => id, notify: text => separate.push(text), log: () => {}, isPaused: () => false, pause: async () => {}, resume: async () => {}, now: () => at });
  lines.setLimits("ada", { perDay: 1, perWake: 100 });
  const row = { agentId: "ada", agentName: "Ada", turnId: "t1", model: "m", inputTokens: 1_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (let n = 0; n < 3; n++) lines.note(row);
  await settle();
  assert.equal(live.hook.openIn("spend").length, 1, "one event");
  assert.equal(adminLines.length, 1, "one admin chat line");
  assert.match(adminLines[0]!, /daily spend line/);
  assert.deepEqual(received, ["spend.alert"], "one webhook delivery");
  assert.deepEqual(separate, [], "no second notice raised on its own");
  at = new Date(at.getTime() + 25 * 3_600_000);
  await lines.sweep();
  await settle();
  assert.deepEqual(received, ["spend.alert", "spend.alert.resolved"]);
  assert.equal(adminLines.length, 1);
  live.stop();
});

test("Settings: an address is HTTPS, its secret is shown when set and when rotated and never when read; a member is refused", async () => {
  const dir = tempDir("help-routes-");
  const targets = new NotifyTargets(join(dir, "notify-webhook.json"));
  const acts: string[] = [];
  let admin = true;
  const deps = (body: Record<string, unknown>) => ({ targets, hook: { test: async () => ({ delivered: true }), deliveries: () => [] }, readJson: async () => body, refusedAdmin: () => !admin,
    agentIds: () => ["ada"], record: (...lines: { act: string }[]) => { acts.push(...lines.map(line => line.act)); } }) as unknown as HelpWebhookRouteDeps;
  assert.equal((await helpWebhookRoute("POST /api/help-webhook", deps({ url: "http://hooks.example/" })))?.status, 400);
  const set = await helpWebhookRoute("POST /api/help-webhook", deps({ url: "https://hooks.example/" }));
  const secret = (set!.body as { secret: string }).secret;
  assert.match(secret, /^whsec_/);
  assert.doesNotMatch(JSON.stringify((await helpWebhookRoute("GET /api/help-webhook", deps({})))?.body), /whsec_/);
  const rotated = (await helpWebhookRoute("POST /api/help-webhook/rotate", deps({})))?.body as { secret: string };
  assert.notEqual(rotated.secret, secret);
  assert.equal((await helpWebhookRoute("POST /api/help-webhook", deps({ scope: "nobody", url: "https://x.example/" })))?.status, 404);
  assert.deepEqual(acts, ["notify.webhook-set", "notify.webhook-rotate"]);
  admin = false;
  assert.equal((await helpWebhookRoute("GET /api/help-webhook", deps({})))?.status, 0);
  assert.equal(await helpWebhookRoute("GET /api/spend", deps({})), undefined);
});

test("the address that passed the check is the one dialled: a second, private answer never reaches a socket (INV-3000)", async () => {
  const answers = [["93.184.216.34"], ["10.0.0.7"], ["10.0.0.7"], ["10.0.0.7"]];
  let lookups = 0;
  const w = await world(() => 204, { lookup: async () => answers[Math.min(lookups++, answers.length - 1)]! });
  w.targets.set(ORG_SCOPE, "https://rebind.example/hook");
  noteRoutineEnd(w.ledger, "a", "ada", "failed", undefined);
  await settle();
  assert.equal(lookups, 1, "one lookup per request: what is dialled is what was judged");
  assert.deepEqual(w.dialled, [{ address: "93.184.216.34", port: 443, tls: true, servername: "rebind.example" }]);
  assert.equal(w.received.length, 1);
  assert.equal(w.received[0]!.headers.get("host"), "rebind.example", "the original name for Host and TLS");
  noteRoutineEnd(w.ledger, "b", "ada", "failed", undefined); // the next request is judged again, and now refused
  await settle();
  assert.equal(w.dialled.length, 1);
  assert.match(w.outbox.pending()[0]?.lastError ?? "", /10\.0\.0\.7/);
});

test("after a restart: what cleared while the host was down is told cleared once; what is still open is not told again", async () => {
  const dir = tempDir("help-restart-");
  const statePath = join(dir, "help-webhook-told.json");
  const first = await world(() => 204, { dir, statePath });
  first.targets.set(ORG_SCOPE, "https://hooks.example/");
  noteRoutineEnd(first.ledger, "gone", "ada", "failed", undefined);
  noteRoutineEnd(first.ledger, "stays", "ada", "failed", undefined);
  first.hook.observe("approvals", [{ key: "approval:a1", kind: "approval.waiting", since: new Date(START).toISOString(), agent: "ada", approval: "a1" },
    { key: "approval:a2", kind: "approval.waiting", since: new Date(START).toISOString(), agent: "ada", approval: "a2" }]);
  await settle();
  first.hook.stop(); // the host stops
  assert.equal(first.received.length, 4);
  // While it is down, one routine runs well again (its entry closes) and one approval is answered.
  noteRoutineEnd(first.ledger, "gone", "ada", "done", undefined);

  const second = await world(() => 204, { dir, statePath });
  second.hook.reconcile();
  second.hook.observe("approvals", [{ key: "approval:a2", kind: "approval.waiting", since: new Date(START).toISOString(), agent: "ada", approval: "a2" }]);
  second.hook.reconcile(); // twice: still once
  await settle();
  const told = second.events().map(event => `${event.type} ${(event.routine as { slug: string } | undefined)?.slug ?? (event.approval as { id: string }).id}`);
  assert.deepEqual(told.sort(), ["approval.waiting.resolved a1", "run.failed.resolved gone"]);
  for (const event of second.events()) assert.deepEqual(helpEventProblems(event), []);
});

test("INV-3010: recovery supersedes only the matching open, including after restart and operator retry", async () => {
  const dir = tempDir("hook-order-"), statePath = join(dir, "state.json");
  const before = await world(() => 429, { dir, statePath });
  before.targets.set(ORG_SCOPE, "https://hooks.example/");
  for (const slug of ["a", "b"]) noteRoutineHelp(before.ledger, slug, "ada", "credential", "chris");
  await settle();
  const pending = before.outbox.pending();
  assert.equal(pending.length, 2);
  before.hook.stop();
  const w = await world(() => 204, { dir, statePath });
  noteRoutineEnd(w.ledger, "a", "ada", "done", undefined);
  const key = pending[0]!.chatKey;
  await w.sender.retry(key, w.hook.door(key)!);
  await settle();
  assert.deepEqual(w.events().map(e => [e.subject, e.type]), [
    [before.events()[0]!.subject, "run.needs_human.resolved"],
    [before.events().at(-1)!.subject, "run.needs_human"],
  ]);
  assert.equal(w.outbox.get(pending[0]!.id)?.status, "dropped");
  assert.equal(w.outbox.pending().length, 0);
});

test("INV-3011: spend windows survive restarts and distinguish both phases from later windows", async () => {
  const { SpendLimits } = await import("../host/spend-limits.ts");
  const dir = tempDir("repeat-spend-"), events: { type: string; eventId: string; subject: string }[] = [], told: string[] = [];
  for (const hours of [0, 1, 24, 25, 48]) {
    const now = () => new Date(START + hours * 3_600_000);
    const live = startHelpWebhook({ home: dir, envUrl: "https://hooks.example/org", origin: () => undefined,
      outbox: new Outbox(join(dir, "outbox"), now), enabled: () => true, turns: new Set(), chatDoor: () => undefined, log: () => {}, now,
      host: { exceptions: new ExceptionLedger(join(dir, "exceptions.jsonl")), policy: { pending: () => [] }, bus: { pausedChains: () => [] } },
      registry: { tryGet: () => ({ profile: { name: "Ada" } }) },
      sender: { send: async input => { events.push(JSON.parse(input.text)); return { delivered: true }; }, retry: async () => {} } });
    const limits = new SpendLimits({ ...live.spendPath(text => told.push(text)), now, ledger: () => [], rates: () => ({}),
      pause: async () => {}, resume: async () => {}, isPaused: () => false, notify: () => {}, nameOf: id => id, log: () => {} }, join(dir, "limits.jsonl"));
    if (hours < 48) limits.alertOnce("ceiling agent ada", 24, "threshold", "ada");
    await limits.sweep();
    live.stop();
  }
  assert.deepEqual(told, ["threshold", "threshold"]);
  assert.deepEqual(events.map(e => e.type), ["spend.alert", "spend.alert.resolved", "spend.alert", "spend.alert.resolved"]);
  assert.equal(new Set(events.map(e => e.eventId)).size, 4);
  assert.equal(events[0]!.subject, events[1]!.subject);
  assert.equal(events[2]!.subject, events[3]!.subject);
  assert.notEqual(events[0]!.subject, events[2]!.subject);
});

test("INV-3011: a delayed spend recovery pairs with its original window after another opens", async () => {
  let status = 204;
  const w = await world(() => status);
  w.targets.set(ORG_SCOPE, "https://hooks.example/");
  const raise = (at: number) => w.hook.declare("spend", { key: "spend:long run ada", kind: "spend.alert",
    since: new Date(at).toISOString(), expires: at + 86_400_000 });
  raise(START);
  await settle();
  status = 429;
  w.hook.clear("spend", () => true);
  await settle();
  status = 204;
  raise(START + 86_400_000);
  await settle();
  assert.equal(w.outbox.pending().length, 0);
  const events = w.events();
  assert.equal(events.at(-1)!.type, "spend.alert.resolved");
  assert.equal(events.at(-1)!.subject, events[0]!.subject);
  assert.notEqual(events.at(-2)!.subject, events[0]!.subject);
});

test("a 500 response does not prove the receiving service skipped processing", async () => {
  const w = await world(() => 500);
  w.targets.set(ORG_SCOPE, "https://hooks.example/");
  noteRoutineEnd(w.ledger, "a", "ada", "failed", undefined);
  await settle();
  assert.equal(w.received.length, 1);
  assert.equal(w.outbox.problems()[0]?.uncertain, true);
  assert.deepEqual(w.waits, []);
});
