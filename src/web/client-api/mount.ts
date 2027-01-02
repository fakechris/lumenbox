/**
 * The client API wired to the server's own parts, so `server.ts` mounts it in two lines (docs/106 §4).
 * Everything the frame and the handlers read comes through `ClientApiDeps`; this is the one place
 * that names the server's objects.
 */

import { pilotApi, type PilotBinding } from "./pilot.ts";
import type { LedgerAccess } from "./ledgers.ts";
import type { ForkAccess } from "../fork-read.ts";
import { conversationIdOf } from "./conversations.ts";
import type { StartAccess } from "./start.ts";
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import type { AgentRegistry } from "../../agents/registry.ts";
import { attentionFor } from "../../host/attention.ts";
import { type Principals, soleAdmin } from "../../host/principals.ts";
import type { AgentFacts } from "../agent-facts.ts";
import type { AgentPauses } from "../../host/agent-pause.ts";
import type { WriteAdminAct } from "../../host/admin-ledger.ts";
import type { AgentPauseAccess } from "./agents.ts";
import type { Task } from "../../host/tasks.ts";
import type { StageWorld } from "../../host/task-stage.ts";
import { tr } from "../../i18n/messages.ts";
import type { Locale } from "../../i18n/locale.ts";
import { ACCESS_PREFIX, type DeviceHolder, DeviceStore } from "../device-credentials.ts";
import { DeviceSignIns, type DoorOutcome, type PairingFor } from "../device-sign-in.ts";
import { type JoinDesk, JoinWaits } from "../join-waits.ts";
import type { CodeLook } from "../../mobile-relay/ended-codes.ts";
import { installationOf, pairingCodeOf } from "./pairing-code.ts";
import { ownerMark, reachOf } from "../reach.ts";
import { IdempotencyStore } from "../idempotency.ts";
import type { McpTokenStore } from "../mcp-tokens.ts";
import type { Attempt, SignInDoor, SignInGuard } from "../sign-in-limits.ts";
import type { TokenRecord } from "../token-ledger.ts";
import type { DeviceAuth } from "./auth.ts";
import { type ApprovalAnswerDeps, answerApproval } from "../approval-answer.ts";
import { type DecisionWorld, decisionsFor, questionsFor, seesWait, viewerOf } from "../decisions.ts";
import { type OutboxAnswerDeps, answerDraft } from "../outbox-answer.ts";
import { type SecretAnswerDeps, answerSecret, dismissSecret } from "../secret-requests.ts";
import { type DecisionAccess, inboxChanges, inboxRouting } from "./inbox.ts";
import type { InboxReplyAccess } from "./inbox-replies.ts";
import { type ChatWorld, chatAccess } from "./chat-access.ts";
import { type DeliverableLink, type FileAccess, deliverableRefs } from "./deliverables.ts";
import { ClientDesktopTickets, type DesktopAccess } from "./desktops.ts";
import { desktopIndexOn } from "../../box/boxes.ts";
import type { BoxClient } from "../../box/client.ts";
import { readSent, readSnapshot } from "../../host/task-deliverables.ts";
import { CHANGES_LEDGER, ChangeLedger, RETAIN_DAYS, replyItemId } from "./change-ledger.ts";
import { type ReceiptAccess, answeredOf, receiptChanges } from "./receipts.ts";
import { consentRecordAt } from "../../host/consent-record.ts";
import { whoAnswered } from "../consent-in-thread.ts";
import { type ClientApiDeps, type ClientPerson, type ClientWorld, clientApi } from "./frame.ts";
import { type BoxSources, heldBoxes } from "./boxes.ts";
import { pushDispatch, wakeDevices } from "./push.ts";
import { PushLog } from "./push-log.ts";
import { parsePushGatewayUrl } from "../../push-gateway/gateway-url.ts";
import { parseAppRedirects } from "../app-redirects.ts";

export const CLIENT_API_IDEMPOTENCY = "client-api-idempotency.jsonl";
/** Devices' credentials, as hashes (device-credentials.ts). */
export const DEVICES_FILE = "devices.json";
/** Phones waiting for an Admin to let their person in, as hashes (join-waits.ts). */
export const JOIN_WAITS_FILE = "join-waits.json";

/** The pause as the client API reads and takes it: the server's own, bound, and the ledger the page's Pause writes to. */
const pauseAccess = (from: { agents: Pick<AgentPauses, "pauseOf" | "pause" | "resume">; record: WriteAdminAct }): AgentPauseAccess => ({
  pauseOf: id => from.agents.pauseOf(id), pause: (id, by, reason) => from.agents.pause(id, by, reason), resume: (id, by) => from.agents.resume(id, by), record: from.record,
});

export function mountClientApi(server: {
  tokens: McpTokenStore;
  principals: Principals;
  homeOf(personId: string): { id: string } | undefined;
  version: string;
  buildCommit?: string;
  /** Which installation this is (installation-identity.ts): `meta.installation`'s `id` and `name`. */
  installation?: { id(): string; name(): string };
  /** The limiter as it is now: it is replaced when the exposure level is read, after this is built. */
  signIns(): SignInGuard;
  attemptFrom(req: IncomingMessage, door: SignInDoor): Attempt;
  home: string;
  log(line: string): void;
  registry: AgentRegistry;
  /** The board's work now; empty before the orchestrator has a board. */
  tasks(): readonly Task[];
  /** Whether an agent is in a turn now. */
  working(agentId: string): boolean;
  /** Boxes the installation shows nobody (reach.ts). */
  unavailable(): ReadonlySet<string>;
  /** The page's two questions about a task in flight, as its attention asks them. */
  taskActive(task: Task): boolean;
  checkPending(task: Task): boolean;
  /** What a task's stage reads beside its record: the one the page's task view and the side door read (server.ts). */
  stageWorld?(task: Task): StageWorld;
  /** Told of every task made or changed: the board's own hooks (TaskStore.onCreate, onChange). */
  onTask(listener: (task: Task) => void): void;
  /** `tokens.jsonl` (token-ledger.ts): every device signed in, rotated and ended goes there with who. */
  recordToken(record: TokenRecord): void;
  /** A credential's line before it exists (a device signed in, a pairing code shown); throws when it cannot be written, and none is made (INV-2313). */
  recordMint(record: TokenRecord): void;
  /** The doors a person signs in through on the web now, and the installation's public address (sign-in.ts). */
  doors(): readonly { id: string; name: string; type: string }[];
  publicUrl(): string | undefined;
  /** A person signed in on a device: their own computer, if they are owed one (auto-personal-box.ts `arrive`). */
  arrived(personId: string, locale: Locale): void;
  /** Where somebody who asked to join from a phone stands now (activation-routes.ts). Absent: their phone signs in again. */
  joins?: JoinDesk;
  /** Open desktops let go of anybody whose access ended (open-desktops.ts). */
  desktops: { recheck(): void };
  /** What waits on people and how each is answered: the page's own paths (decisions.ts, approval-answer.ts, outbox-answer.ts, secret-requests.ts). */
  decisions: {
    replies?: InboxReplyAccess;
    world: DecisionWorld; approvals: ApprovalAnswerDeps; drafts: OutboxAnswerDeps; secrets: SecretAnswerDeps;
    /** The person's words to an agent, as the page's message is sent. */
    say(personId: string, agentId: string, conversation: string, text: string, questionId?: string): Promise<void>;
    /** A decision on work as the page's buttons make it. */
    work(personId: string, taskId: string, decision: "done" | "keep-open" | "put-off" | "stop", until?: string, note?: string): Promise<{ ok: true } | { ok: false; why: string }>;
  };
  /** Conversations: what the page draws of them, its send path and Stop, a chat's files (chat-access.ts). */
  tracer?: ClientApiDeps["tracer"];
  chat: ChatWorld;
  /** The task board's file, beside which the kept copies are (task-deliverables.ts); undefined with no board. And whether an agent's sandbox has a desktop to watch now. */
  tasksFile(): string | undefined;
  boxClient(agentId: string): BoxClient | undefined;
  /** `AGENTBOX_APP_REDIRECTS` as given (config.ts): the https app links a sign-in's code may go to (docs/110 §4.4). */
  appRedirects?: string | undefined;
  /** `AGENTBOX_PUSH_GATEWAY_URL` as given (config.ts): where phones are woken from; unset, LumenBox's own gateway (docs/110 §5). */
  pushGatewayUrl?: string | undefined;
  /** The event ledger and routines' runs as the page reads them (ledgers.ts). */
  ledgers?: LedgerAccess;
  /** The shelf, an agent's skills and the routine switch, as the page has them (start.ts). */
  start?: StartAccess;
  /** Background runs as the page reads and stops them (fork-read.ts `forkAccess`, INV-2710). */
  forks?: ForkAccess;
  /** What the page's box lists read beyond the registry: the connections, and a person's personal computers (boxes.ts, INV-2752). */
  boxes?: Pick<BoxSources, "connected" | "personal">;
  /** Each person's unread, as the page's rows read and write it (agent-facts.ts, INV-2708). */
  unread?: AgentFacts;
  /** The page's pause (host/agent-pause.ts, INV-1554) and the administration ledger its Pause writes to (INV-2535). */
  pauses?: { agents: Pick<AgentPauses, "pauseOf" | "pause" | "resume">; record: WriteAdminAct };
}) {
  const { registry, principals } = server;
  // The operator's look and the one Admin's are one reader's, as a token minted with nobody signed in is that Admin's (INV-1681).
  if (server.unread !== undefined) {
    server.unread.soleAdmin = () => soleAdmin(principals.list());
    server.unread.organisation = () => principals.installation().mode === "organisation";
  }
  // What changed, on disk, for a client that comes back later (change-ledger.ts).
  const changes = new ChangeLedger(join(server.home, CHANGES_LEDGER), server.log);
  // A fork's every step is a change of its own, routed by its agent as its conversation is; the conversation that started it is named.
  server.forks?.onChange(fork => { changes.append({ type: "fork", id: fork.id, op: "upsert", assigneeId: fork.agentId, conversationId: conversationIdOf(fork.agentId, fork.parent) }); });
  // A deliverable handed over is a change of its own, routed as its work is; each is written once.
  const delivered = new Set(changes.lastOf("deliverable").keys());
  server.onTask(task => {
    const routed = { requester: task.requester, ...(task.assigneeId !== undefined ? { assigneeId: task.assigneeId } : {}) };
    changes.append({ type: "work", id: task.id, op: "upsert", ...routed });
    for (const ref of deliverableRefs(task)) if (!delivered.has(ref.id)) { delivered.add(ref.id); changes.append({ type: "deliverable", id: ref.id, op: "upsert", workId: task.id, ...routed }); }
  });
  // Agents change in files the registry reads, with no event of their own: what a client shows of each is fingerprinted,
  // and a change to the print, a new agent or one gone is written. On start, against the ledger's last word, so a
  // restart announces only what did change; then before each read of the ledger and every few seconds.
  const printOf = (id: string): { print: string; boxId: string } => {
    const record = registry.tryGet(id)!, box = registry.boxOf(id);
    // A pause is part of what an Admin is shown (INV-2535); an agent never paused prints as it did before.
    const pause = server.pauses?.agents.pauseOf(id);
    const shown = [record.profile.name, record.profile.title ?? "", record.profile.description, record.profile.tags ?? [], record.profile.hidden === true, box.id, box.name, ...(pause !== undefined ? [pause.at] : [])];
    return { print: createHash("sha256").update(JSON.stringify(shown)).digest("base64url").slice(0, 16), boxId: box.id };
  };
  const noteAgents = (): void => {
    const last = changes.lastOf("agent"), present = new Set<string>();
    for (const record of registry.list()) {
      present.add(record.id);
      const now = printOf(record.id), before = last.get(record.id);
      if (before === undefined || before.op === "delete" || before.print !== now.print) changes.append({ type: "agent", id: record.id, op: "upsert", ...now });
    }
    for (const [id, line] of last) if (line.op !== "delete" && !present.has(id)) changes.append({ type: "agent", id, op: "delete", ...(line.boxId !== undefined ? { boxId: line.boxId } : {}) });
  };
  noteAgents();
  const agentWatch = setInterval(noteAgents, 5_000);
  agentWatch.unref();
  const world: ClientWorld = {
    reachOf: person => reachOf(() => ({ personId: person.id, known: true, ...ownerMark(principals.installation(), person.id) }), {
      boxById: id => registry.boxById(id), boxIdOf: id => (registry.has(id) ? registry.boxOf(id).id : undefined), unavailable: server.unavailable,
    }),
    agents: () => registry.list().map(record => {
      const box = registry.boxOf(record.id);
      return {
        id: record.id, name: record.profile.name, ...(record.profile.title !== undefined ? { title: record.profile.title } : {}), description: record.profile.description,
        boxId: box.id, boxName: box.name, teams: record.profile.tags ?? [], hidden: record.profile.hidden === true, working: server.working(record.id), hasDesktop: hasDesktop(record.id),
      };
    }),
    heldBoxes: person => heldBoxes({
      mode: () => principals.installation().mode, installationBox: () => registry.box.id, entries: () => registry.listBoxes(),
      connected: () => server.boxes?.connected() ?? new Set(), personal: id => server.boxes?.personal(id) ?? [],
    }, person.id),
    tasks: server.tasks,
    // The page's own attention (GET /api/attention), for one person and these tasks: what makes the "waiting on you" mark and the board's order.
    attention: (person, tasks) => attentionFor({
      // The open questions as the page's attention reads them (decisions.ts `questionsFor`, INV-2750): work an agent asked about waits on its person here too.
      principalId: person.id, identities: [...(principals.byId(person.id)?.identities ?? []), ...(principals.byId(person.id)?.aliases ?? [])],
      ...(server.decisions.world.taskIsOf ? { owns: (kept: string) => server.decisions.world.taskIsOf!(kept, { principalId: person.id }) } : {}),
      tasks, questions: questionsFor(server.decisions.world, { all: false, sees: world.reachOf(person) }),
      nameOf: id => registry.tryGet(id)?.profile.name ?? principals.byId(id)?.name ?? id,
      agentIds: new Set(registry.list().map(agent => agent.id)), personIds: new Set(principals.list().flatMap(entry => [entry.id, ...entry.identities])),
      active: server.taskActive, checkPending: server.checkPending,
    }),
    // Unreadable, the stage is left out rather than guessed (INV-2709); the log says why.
    stageWorld: task => {
      try {
        return server.stageWorld?.(task);
      } catch (error) {
        server.log(`work ${task.id}: its stage could not be read (${error instanceof Error ? error.message : String(error)})`);
        return undefined;
      }
    },
    actor: id => {
      const agent = registry.tryGet(id);
      if (agent !== undefined) return { kind: "agent", name: agent.profile.name };
      const person = principals.byId(id);
      return person === undefined ? undefined : { kind: "person", name: person.name };
    },
    changes,
    noteAgents,
  };
  const attempt = (req: IncomingMessage) => server.attemptFrom(req, "client-api");
  let pilot: ReturnType<typeof pilotApi> | undefined;
  const devices = new DeviceStore(join(server.home, DEVICES_FILE), server.log, server.recordToken, undefined, server.recordMint);
  const signIns = new DeviceSignIns();
  const waits = server.joins === undefined ? undefined : new JoinWaits(join(server.home, JOIN_WAITS_FILE), server.joins, server.log);
  /** A device's sign-in is its person's while they are on the roster and, made from a sign-in, that sign-in is still one of theirs. */
  const holds = (holder: { principalId: string; identity: string; via: "sign-in" | "person" }): boolean => {
    principals.reload();
    if (principals.byId(holder.principalId) === undefined) return false;
    return holder.via === "person" || (principals.isKnown(holder.identity) && principals.resolve(holder.identity).id === holder.principalId);
  };
  const pushDevice = (holder: DeviceHolder) => holder.pilotAudience === undefined ? holds(holder) : pilot?.holds(holder) === true;
  const privateDevice = (holder: DeviceHolder) => holder.pilotAudience === undefined && holds(holder);
  // An entry that is not an app link is left out — that app cannot sign in, nothing else can — and the log names it.
  const appRedirects = parseAppRedirects(server.appRedirects);
  for (const line of appRedirects.refused) server.log(line);
  const deviceAuth: DeviceAuth = {
    appRedirects: appRedirects.addresses,
    providers: locale => server.doors().map(door => ({
      id: door.id, type: door.type, displayName: door.name.toLowerCase() === door.type ? tr(`page.bootstrap.vendor-${door.type}`, locale) : door.name,
    })),
    start: input => {
      const base = server.publicUrl()?.trim().replace(/\/+$/, "");
      if (base === undefined || base === "" || !server.doors().some(door => door.id === input.providerId)) return undefined;
      const started = signIns.start(input);
      return { authorizationUrl: `${base}/auth/${encodeURIComponent(input.providerId)}?device=${started.id}`, expiresAt: started.expiresAt };
    },
    exchange: (code, verifier, check) => signIns.exchange(code, verifier, check),
    pair: code => signIns.pair(code),
    lookAtPairing: code => signIns.lookAtPairing(code),
    holds,
    signIn: input => devices.signIn(input),
    credentialOf: token => { const found = devices.clientFor(token, holds); return "credential" in found ? found.credential : undefined; },
    refresh: token => devices.refresh(token, privateDevice),
    list: id => devices.list(id),
    remove: (id, why, by, may) => devices.remove(id, why, by, may),
    ended: () => ended(),
    arrived: server.arrived,
    askedWords: locale => tr("device.asked-to-join", locale),
    waits,
  };
  const { decisions } = server;
  const membersAnswerSecrets = () => principals.installation().mode === "organisation";
  const inboxOf = async (person: ClientPerson) => {
    const reach = world.reachOf(person), roster = principals.byId(person.id);
    const viewer = viewerOf({ id: person.id, identities: roster?.identities ?? [], aliases: roster?.aliases ?? [] }, reach, person.role);
    const found = await decisionsFor(decisions.world, viewer);
    return {
      items: [...found.mine, ...found.unread], approvals: decisions.world.approvals(), drafts: decisions.world.drafts(), tasks: decisions.world.tasks(),
      secrets: decisions.secrets.pending.list().filter(request => seesWait(decisions.world, viewer, request)), paused: decisions.world.paused(),
    };
  };
  // What became of what waited: the gate's record of consents, read by the conversation's lines too, and the board (receipts.ts).
  const consents = consentRecordAt(decisions.approvals.policy.path);
  const receipts: ReceiptAccess = {
    consents: () => consents.all(),
    consentVisible: (row, person) => seesWait(decisions.world, viewerOf({ id: person.id, identities: [] }, world.reachOf(person), person.role), row),
    whoAnswered: (row, me) => whoAnswered(row, principals, me),
    personOf: id => { const person = principals.byId(id); return person === undefined ? undefined : { id: person.id, name: person.name }; },
  };
  // What waits on anybody, diffed against what the ledger last said: a change record per item that came or went, routed, never its words.
  let noting: Promise<void> | undefined;
  const noteInbox = (): Promise<void> => (noting ??= (async () => {
    const everyone = { principalId: "", identities: [], all: true, sees: { agent: () => true, box: () => true, task: () => true } };
    const all = await decisionsFor(decisions.world, everyone);
    const found = { items: [...all.mine, ...all.unread], approvals: decisions.world.approvals(), drafts: decisions.world.drafts(), tasks: decisions.world.tasks(), secrets: decisions.secrets.pending.list() };
    const ownerOfSecret = membersAnswerSecrets() ? decisions.secrets.ownerOf : undefined;
    const replies = (decisions.replies?.pending() ?? []).map(reply => ({ id: replyItemId(reply.id), ...(reply.ownerId === undefined ? {} : { requester: reply.ownerId }) }));
    for (const line of inboxChanges(changes.lastOf("inbox"), [...inboxRouting(found, ownerOfSecret), ...replies])) changes.append(line);
    // And what was answered: a record per receipt not yet told of, oldest first (receipts.ts). One the ledger has let go of is not told again.
    const answered = answeredOf(decisions.world.tasks(), receipts.consents(), id => registry.has(id));
    const horizon = Date.now() - (RETAIN_DAYS - 1) * 24 * 3_600_000;
    for (const line of receiptChanges(new Set(changes.lastOf("receipt").keys()), answered, horizon)) changes.append(line);
  })().catch(error => { server.log(`inbox changes: ${error instanceof Error ? error.message : String(error)}`); }).finally(() => { noting = undefined; }));
  const inboxWatch = setInterval(() => { void noteInbox(); }, 5_000);
  inboxWatch.unref();
  const decisionAccess: DecisionAccess = {
    ...(decisions.replies !== undefined ? { replies: decisions.replies } : {}),
    inbox: inboxOf,
    answerApproval: input => answerApproval(decisions.approvals, input),
    answerDraft: (id, answer, by, decider) => answerDraft(decisions.drafts, id, answer, by, decider),
    say: (person, agentId, conversation, text, questionId) => decisions.say(person.id, agentId, conversation, text, questionId),
    membersAnswerSecrets,
    saveSecret: (id, value, by, forAgent, group) => answerSecret(decisions.secrets, id, value, by, forAgent, undefined, group),
    dismissSecret: (id, by, forAgent, group) => dismissSecret(decisions.secrets, id, by, { agentId: forAgent, group }),
    work: (person, taskId, decision, until, note) => decisions.work(person.id, taskId, decision, until, note),
    stepUpKeyOf: id => devices.stepUpKeyOf(id),
    noteInbox,
  };
  const chat = chatAccess(server.chat, registry, changes, server.log);
  /** Whether the credential with this id still works: a device not ended whose sign-in is still its person's, or a token not revoked and in time. */
  const credentialLive = (id: string): boolean => (id.startsWith("dev_") ? devices.live(id, privateDevice)
    : server.tokens.listClient().some(credential => credential.id === id && Date.parse(credential.expiresAt) > Date.now()));
  const links = new Map<string, DeliverableLink>();
  const files: FileAccess = {
    bytes: (task, item) => { const file = server.tasksFile(); return file === undefined ? undefined : readSnapshot(file, task.id, item); },
    sent: (agentId, conversation, sha256) => { const file = server.tasksFile(); return file === undefined ? undefined : readSent(file, agentId, conversation, sha256); }, // what the page's link opens too (INV-2770)
    links: { put: link => { const now = Date.now(); for (const [secret, kept] of links) if (kept.expiresAt < now) links.delete(secret); links.set(link.secret, link); }, get: secret => links.get(secret),
      find: (credentialId, deliverableId) => [...links.values()].find(link => link.credentialId === credentialId && link.deliverableId === deliverableId && link.expiresAt > Date.now()) },
    live: credentialLive,
  };
  const tickets = new ClientDesktopTickets();
  /** A desktop to watch now: the agent's sandbox is connected and has screens (a host box only when it opened this machine's own). */
  function hasDesktop(agentId: string): boolean {
    const box = registry.boxOf(agentId);
    return server.boxClient(agentId) !== undefined && desktopIndexOn(box, () => 0) !== undefined;
  }
  const desktops: DesktopAccess = {
    desktopOf: agentId => {
      if (!registry.has(agentId) || !hasDesktop(agentId)) return undefined;
      const box = registry.boxOf(agentId), boxId = box.id, display = desktopIndexOn(box, () => registry.displayIndexFor(agentId))!;
      return { boxId, display, path: `/desktop/${boxId === registry.box.id ? "" : `b/${boxId}/`}${display}/websockify`, relayPath: `/vnc-ro/${display}/websockify` };
    },
    issue: ticket => tickets.issue(ticket),
    boxClient: server.boxClient,
  };
  /** A client's ticket's holder may watch while the credential works and the person may still enter the box. */
  const mayWatch = (holder: { personId: string; credentialId: string; boxId: string }): boolean => {
    principals.reload();
    return principals.byId(holder.personId) !== undefined && credentialLive(holder.credentialId) && world.reachOf({ id: holder.personId, name: "", role: "viewer" }).box(holder.boxId);
  };
  // A gateway address that cannot be used turns push off, and says so.
  const gateway = parsePushGatewayUrl(server.pushGatewayUrl);
  if ("error" in gateway) server.log(`push: off: ${gateway.error}`);
  const dispatch = pushDispatch({
    gateway: "url" in gateway ? gateway.url : undefined, log: new PushLog(), warn: server.log,
    gone: token => { if (devices.dropPushToken(token) > 0) server.log("push: the gateway said a phone's app is gone; it is woken no more"); },
  });
  const deps: ClientApiDeps = {
    world,
    files,
    desktops,
    decisions: decisionAccess,
    tracer: server.tracer,
    chat: chat.access,
    // A device's access token to the device store, any other to the token store: each prefix has one home.
    tokens: {
      clientFor: (presented, now) => (presented?.startsWith(ACCESS_PREFIX) === true ? devices.clientFor(presented, privateDevice) : server.tokens.clientFor(presented, now)),
      touch: (id, now) => (id.startsWith("dev_") ? devices.touch(id) : server.tokens.touch(id, now)),
    },
    devices: deviceAuth,
    person: id => {
      server.principals.reload(); // the roster as it is now: a person removed a moment ago is removed here too
      const person = server.principals.byId(id);
      return person === undefined ? undefined : { id: person.id, name: person.name, role: person.role };
    },
    installationMode: () => server.principals.installation().mode,
    ...(server.installation !== undefined ? { installation: () => ({ id: server.installation!.id(), name: server.installation!.name() }) } : {}),
    version: server.version, buildCommit: server.buildCommit,
    homeAgentOf: id => server.homeOf(id)?.id,
    signIns: {
      blocked: req => server.signIns().blocked(attempt(req)), failed: (req, reason) => server.signIns().failed(attempt(req), reason),
      succeeded: (req, account) => server.signIns().succeeded({ ...attempt(req), account }),
    },
    address: req => attempt(req).address,
    idempotency: new IdempotencyStore({ ttlMs: 24 * 60 * 60_000, persistTo: join(server.home, CLIENT_API_IDEMPOTENCY) }),
    secretIdempotency: new IdempotencyStore({ ttlMs: 30_000 }),
    log: server.log,
    push: {
      set: (id, push) => devices.setPush(id, push), clear: id => devices.clearPush(id), dispatch,
      of: id => devices.pushTargets(pushDevice).find(target => target.credential.id === id)?.push,
      testSeq: id => changes.append({ type: "push-test", id, op: "upsert" }).seq,
    },
    ...(server.ledgers !== undefined ? { ledgers: server.ledgers } : {}), ...(server.unread !== undefined ? { unread: server.unread } : {}),
    receipts, ...(server.forks !== undefined ? { forks: server.forks } : {}), ...(server.start !== undefined ? { start: server.start } : {}),
    ...(server.pauses !== undefined ? { pauses: pauseAccess(server.pauses) } : {}),
  };
  const api = clientApi(deps);
  // Phones woken as the ledger is written (push.ts), by the dispatcher a device's test goes through too.
  const stopWaking = wakeDevices({ deps, targets: () => devices.pushTargets(pushDevice), dispatch });
  /** A credential ended here or by a person's access ending: what it had open lets go now. */
  function ended(): void {
    api.recheckStreams();
    pilot?.recheckStreams();
    server.desktops.recheck();
  }
  return {
    ...api,
    pilot(binding: PilotBinding) {
      pilot = pilotApi(deps, devices, binding);
      return pilot;
    },
    /** Everything the page is sent, as it happens: a conversation's live stream, and what its change records are written from. */
    live: chat.live,
    /** A conversation's files, the page's way in (conversation-uploads.ts, INV-2492): the same store and the same uploads a phone's go to. */
    files: { store: chat.access.store, uploads: chat.access.uploads },
    /** A credential was ended outside this module (a token revoked on the page): what it had open lets go now. */
    ended: () => ended(),
    /** A desktop socket that came with a client's ticket, or through the relay: what it is let into, or why not; undefined for the page's own. */
    desktopUpgrade: (pathname: string, search: string, remoteAddress: string) =>
      tickets.admit(pathname, search, remoteAddress.startsWith("relay:") ? remoteAddress.slice("relay:".length) : undefined, mayWatch, registry.box.id),
    /** The door's half of a device's sign-in (door-sign-in.ts). */
    doorSignIn: {
      take: (id: string) => signIns.take(id),
      finish: (id: string, outcome: DoorOutcome, providerId: string) => signIns.finish(id, outcome.kind === "asked" ? { ...outcome, source: server.joins?.source(providerId) } : outcome),
    },
    /** The waits themselves, for the page that waits in a browser (join-wait-page.ts). */
    joinWaits: waits,
    /** An Admin turned a request to join down: the phones that wait on it are told so, whatever is asked for or approved later. */
    requestTurnedDown: (providerId: string, subject: string) => {
      const identity = `${providerId}:${subject}`;
      signIns.dropAsked([identity]); // signed in a moment ago, and the phone has not yet fetched its wait
      waits?.turnedDown(identity);
    },
    /** The page's half (device-routes.ts): a pairing code to show, a person's devices, and ending one. */
    devices: {
      showPairing: (pairing: PairingFor, by: string) => {
        const shown = signIns.showPairing(pairing); // made, but nobody has it until it is shown: its line first, or it never is
        server.recordMint({
          at: new Date().toISOString(), event: "pairing-shown", kind: "device", for: pairing.principalId, by, expiresAt: new Date(shown.expiresAt).toISOString(),
          ...(pairing.signedInAt !== undefined ? { signedInAt: pairing.signedInAt } : {}),
        });
        return shown;
      },
      list: (principalId: string) => devices.list(principalId),
      remove: (id: string, by: string, may: (device: { principalId: string }) => boolean) => { const done = devices.remove(id, "removed", by, may); if (done) ended(); return done; },
    },
    /** The relay's half (phone-relay.ts, INV-2327): a phone paired in personal mode is a device of this store, judged by the same `holds`. */
    relayDevices: {
      store: devices, holds: privateDevice, ended,
      describe: (look: CodeLook<PairingFor>) => pairingCodeOf(look, { installation: () => installationOf(deps), person: deps.person, holds: privateDevice }),
    },
    /**
     * Somebody's access ended — a directory sync's *left*, an Admin removing them, a sign-out everywhere: their
     * devices end now (`signInOnly`: only those made from these sign-ins), and their open streams and desktops close.
     */
    endAccess(ids: readonly string[], signInOnly: boolean, by: string): void {
      devices.endFor(ids, signInOnly, by);
      signIns.dropFor(ids, signInOnly);
      waits?.dropFor([...ids, ...(signInOnly ? [] : ids.flatMap(id => principals.byId(id)?.identities ?? []))]);
      pilot?.pending.dropFor(ids, signInOnly);
      ended();
    },
    /** When the server stops: no agent diff of an old registry beside a new one, and no stream left open. */
    close: () => { clearInterval(agentWatch); clearInterval(inboxWatch); stopWaking(); dispatch.stop(); chat.close(); changes.close(); },
  };
}
