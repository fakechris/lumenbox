/**
 * Wake-only push (docs/110 §5, INV-2215, wired by INV-2326): a device says how it is woken
 * (`PUT/DELETE /devices/self/push`), the server wakes it when something comes to concern its person,
 * and the phone asks `GET /notifications/{seq}` what about.
 *
 * One home for each part. How a device is woken is the device store's (device-credentials.ts), so a
 * device's end takes it away. What a wake is about is a change record (change-ledger.ts): `seq` is the
 * record's, and the words for it are worked out when the phone asks, from what is true then — an item
 * still waiting on the person (the page's own "waiting on you", web/decisions.ts, through inbox.ts) or
 * work they asked for still ended. A wake is sent only when that question would be answered for the
 * device, so nobody is woken for what they cannot read. Which wakes are held back is wake-rules.ts's
 * (INV-2705); what became of each, sent or not and why, is kept for the device (push-log.ts, INV-2706).
 * What goes to the gateway is `{ to, connId, seq }` (push-gateway/host-dispatch.ts) and nothing else.
 */

import type { Task } from "../../host/tasks.ts";
import { tr } from "../../i18n/messages.ts";
import { isWithinQuietHours, knownTimeZone, sendWakes } from "../../push-gateway/host-dispatch.ts";
import { heldBack, QUIET_CATCH_UP, silentAt, type WakeClass, type WakeHold } from "../../push-gateway/wake-rules.ts";
import type { DevicePush } from "../device-credentials.ts";
import { lastReport } from "../task-board-record.ts";
import { type ChangeLine, isSecretInboxChange, replyIdOf } from "./change-ledger.ts";
import { type Call, type ClientApiDeps, callAs, refuse } from "./frame.ts";
import { inboxOf } from "./inbox.ts";
import { outcomeOfTicket, type PushEntry, type PushLog } from "./push-log.ts";
import { ENDED_WORK_STATES, OPERATIONS, type Operation } from "./schema.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";
import type { ClientCredential } from "../mcp-tokens.ts";

/** Sends wakes and keeps what became of each, for the change ledger's wakes and a device's test alike. */
export interface PushDispatch {
  /** Whether a gateway is configured: without one, nothing is woken. */
  readonly on: boolean;
  readonly log: PushLog;
  /** Wakes these devices for change `seq` (about a `kind`), and records what became of each wake: answered in their order. */
  send(targets: readonly { deviceId: string; push: DevicePush }[], seq: number, kind: string): Promise<PushEntry[]>;
}

/** What the push operations read and do (mount.ts wires it to the device store and the dispatcher). */
export interface PushAccess {
  set(deviceId: string, push: Omit<DevicePush, "updatedAt">): DevicePush | undefined;
  clear(deviceId: string): boolean;
  /** How this device asked to be woken, while it may be. */
  of(deviceId: string): DevicePush | undefined;
  /** A change record for this device's test wake (`push-test`), told to nobody: its `seq`. */
  testSeq(deviceId: string): number;
  dispatch: PushDispatch;
}

const ENDED: ReadonlySet<string> = new Set(ENDED_WORK_STATES);
const NOTIFICATION = OPERATIONS.find(operation => operation.operationId === "getNotification") as Operation;

/** The device asking, or a refusal: only a device is woken. */
function deviceOf(call: Call): string {
  const { credential } = call.caller!;
  return credential.kind === "device" ? credential.id : refuse("device-credential-needed");
}

/** Which class a change wakes as (wake-rules.ts): ended work is a completion; what waits on the person, and a test, need them. */
export const wakeClassOf = (line: Pick<ChangeLine, "type">, item?: { urgent?: boolean }): WakeClass => (line.type === "work" ? "completion" : item?.urgent === true ? "urgent" : "needs-you");

const pushOf = (deviceId: string, push: DevicePush) => ({
  deviceId, connId: push.connId, level: push.level,
  ...(push.quiet !== undefined ? { quietFrom: push.quiet.from, quietUntil: push.quiet.until, timeZone: push.quiet.timeZone, quietCatchUp: QUIET_CATCH_UP } : {}),
  updatedAt: apiTime(push.updatedAt),
});

export function setDevicePush(call: Call) {
  const deviceId = deviceOf(call);
  const body = call.body as { pushToken: string; connId: string; level?: string; quietFrom?: string; quietUntil?: string; timeZone?: string };
  const level = body.level ?? "needs-you";
  if (level !== "needs-you" && level !== "needs-you-and-completions") return refuse("api-param-invalid", { name: "level", why: "needs-you or needs-you-and-completions" });
  const quietGiven = [body.quietFrom, body.quietUntil, body.timeZone].filter(value => value !== undefined).length;
  if (quietGiven !== 0 && quietGiven !== 3) return refuse("api-param-invalid", { name: "quietFrom", why: "quietFrom, quietUntil and timeZone together, or none" });
  if (body.timeZone !== undefined && !knownTimeZone(body.timeZone)) return refuse("api-param-invalid", { name: "timeZone", why: "an IANA time zone" });
  const saved = call.deps.push.set(deviceId, {
    token: body.pushToken, connId: body.connId, level,
    ...(quietGiven === 3 ? { quiet: { from: body.quietFrom!, until: body.quietUntil!, timeZone: body.timeZone! } } : {}),
  });
  // The credential worked a moment ago and its device is gone now: it was ended in between.
  return saved === undefined ? refuse("access-removed") : pushOf(deviceId, saved);
}

export function clearDevicePush(call: Call) {
  const deviceId = deviceOf(call);
  return { deviceId, removed: call.deps.push.clear(deviceId) };
}

/** One wake's outcome as `PushDispatch` names it, with its sentence in the caller's language. */
const dispatchOf = (call: Call, entry: PushEntry) => ({
  at: apiTime(entry.at), ...(entry.seq !== undefined ? { seq: entry.seq } : {}), ...(entry.kind !== undefined ? { kind: entry.kind } : {}),
  outcome: entry.outcome, ...(entry.gatewayError !== undefined ? { gatewayError: entry.gatewayError } : {}), reason: tr(`api.push.outcome.${entry.outcome}`, call.locale),
});

export function getPushDiagnostics(call: Call) {
  const deviceId = deviceOf(call);
  const push = call.deps.push.of(deviceId);
  return {
    deviceId, pushOn: call.deps.push.dispatch.on, registered: push !== undefined,
    ...(push !== undefined ? { level: push.level } : {}),
    ...(push?.quiet !== undefined ? { quietNow: isWithinQuietHours(push.quiet, new Date()), quietCatchUp: QUIET_CATCH_UP } : {}),
    items: call.deps.push.dispatch.log.of(deviceId).map(entry => dispatchOf(call, entry)),
  };
}

/** Wakes the calling device now, the way any wake goes, about a change record of its own that nobody else is told of. */
export async function testDevicePush(call: Call) {
  const deviceId = deviceOf(call);
  const { dispatch } = call.deps.push;
  const push = call.deps.push.of(deviceId);
  if (!dispatch.on || push === undefined) return dispatchOf(call, dispatch.log.record(deviceId, { kind: "test", outcome: dispatch.on ? "not-registered" : "push-off" }));
  // A test needs the person who asked for it, so nothing in the rule holds it back; asked all the same, so the rule stays the one place.
  const hold = heldBack(wakeClassOf({ type: "push-test" }), push, new Date());
  if (hold !== undefined) return dispatchOf(call, dispatch.log.record(deviceId, { kind: "test", outcome: hold }));
  const [sent] = await dispatch.send([{ deviceId, push }], call.deps.push.testSeq(deviceId), "test");
  return dispatchOf(call, sent!);
}

/** Whether the calling device shows a wake of this class silently now (wake-rules.ts); absent for any other caller. */
function silentFor(call: Call, wake: WakeClass): { silent?: boolean } {
  const { credential } = call.caller!;
  const push = credential.kind === "device" ? call.deps.push.of(credential.id) : undefined;
  return push === undefined ? {} : { silent: silentAt(wake, push.quiet, new Date()) };
}

/** The words for change `seq`, for the caller, while what it is about still concerns them; undefined otherwise. */
export async function notificationOf(call: Call, seq: number) {
  const found = call.deps.world.changes.after(seq - 1);
  const line = found.reset ? undefined : found.lines.find(entry => entry.seq === seq);
  if (line === undefined || line.op !== "upsert") return undefined;
  const at = apiTime(line.at);
  if (line.type === "push-test") {
    // A device's own test, to that device only.
    if (call.caller!.credential.id !== line.id) return undefined;
    return { seq, itemId: `test:${seq}`, kind: "test", title: tr("api.notification.test.title", call.locale), body: tr("api.notification.test.body", call.locale), at, ...silentFor(call, wakeClassOf(line)) };
  }
  if (line.type === "inbox") {
    if (isSecretInboxChange(line) && call.deps.installationMode() === "organisation" && !sightOf(call).change(line)) return undefined;
    // Only if it still waits on this person: a push for somebody else's item, or one already answered, says nothing. What may be
    // done about it and where it opens are the inbox item's own fields, from the one reckoning (inbox.ts), never worked out again.
    const item = (await inboxOf(call)).find(entry => entry.id === line.id);
    if (item === undefined) return undefined;
    const reply = replyIdOf(line.id) !== undefined;
    if (reply && (!sightOf(call).change(line) || !item.actions.includes("read-reply") ||
      (line.requester !== undefined && line.requester !== call.caller!.person.id))) return undefined;
    const { agentId, agentName, conversationId, workId, ifIgnored } = item, urgent = item.urgent === true ? { urgent: true } : {};
    return {
      seq, itemId: item.id, kind: item.kind, title: reply ? tr("api.notification.reply.title", call.locale) : item.title,
      body: reply ? tr("api.notification.reply.body", call.locale) : item.detail, at, actions: item.actions, stepUpRequired: item.stepUpRequired,
      ...(agentId !== undefined ? { agentId } : {}), ...(agentName !== undefined ? { agentName } : {}),
      ...(conversationId !== undefined ? { conversationId } : {}), ...(workId !== undefined ? { workId } : {}), ...(ifIgnored !== undefined ? { ifIgnored } : {}),
      ...urgent, ...silentFor(call, wakeClassOf(line, item)),
    };
  }
  if (line.type !== "work") return undefined;
  // Work the person asked for, while it is still ended and they may still read it.
  const task = call.deps.world.tasks().find(row => row.id === line.id);
  if (task === undefined || !ENDED.has(task.status) || task.requester !== call.caller!.person.id || !sightOf(call).task(task)) return undefined;
  const summary = lastReport(task)?.note?.trim();
  return {
    seq, itemId: task.id, kind: "work", title: task.title, body: summary !== undefined && summary !== "" ? summary.slice(0, 200) : tr(`api.notification.work.${task.status}`, call.locale),
    at, work: { id: task.id, state: task.status }, ...silentFor(call, wakeClassOf(line)),
  };
}

export async function getNotification(call: Call) {
  // What waits on people, brought up to date first: the push may have come before the next look.
  await call.deps.decisions.noteInbox();
  return (await notificationOf(call, Number(call.params.seq))) ?? refuse("api-not-found");
}

/** A device that may be woken: the credential a call on its behalf is made with, and how it asked to be woken. */
export interface PushTarget {
  credential: ClientCredential;
  push: DevicePush;
}

/**
 * The one way a wake leaves: `{ to, connId, seq }` to the gateway, a hundred at most a request, and a line per device in
 * `log` — sent, the gateway's refusal by its code, or unreachable. Never the token or the gateway's own words in the log.
 */
export function pushDispatch(options: {
  /** The gateway's origin; undefined: push is off (no gateway, or one that could not be read). */
  gateway: string | undefined;
  log: PushLog;
  /** The gateway said these capabilities are gone (`DeviceNotRegistered`). */
  gone(token: string): void;
  warn(line: string): void;
  fetchImpl?: typeof fetch;
}): PushDispatch & { stop(): void } {
  // Once stopped, nothing more is forgotten: the store may be another server's by then.
  let stopped = false;
  return {
    on: options.gateway !== undefined, log: options.log, stop: () => { stopped = true; },
    async send(targets, seq, kind) {
      const told = new Map<string, Omit<PushEntry, "at">>(), byToken = new Map(targets.map(target => [target.push.token, target.deviceId]));
      try {
        if (options.gateway === undefined) throw new Error("push is off");
        await sendWakes(options.gateway, targets.map(target => ({ token: target.push.token, connId: target.push.connId })), seq, {
          gone: token => { if (!stopped) options.gone(token); },
          ticket: (token, ticket) => { const deviceId = byToken.get(token); if (deviceId !== undefined) told.set(deviceId, { seq, kind, ...outcomeOfTicket(ticket) }); },
          ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        });
      } catch (error) {
        options.warn(`push: change ${seq} woke nobody: ${error instanceof Error ? error.message : String(error)}`);
      }
      const off = options.gateway === undefined;
      return targets.map(target => options.log.record(target.deviceId, told.get(target.deviceId) ?? { seq, kind, outcome: off ? "push-off" : "gateway-unreachable" }));
    },
  };
}

/**
 * Wakes devices as the change ledger is written: a new item waiting on somebody (`inbox` upsert), and work reaching its end
 * (`work` upsert of work now done or dropped that was not before). Each wake is decided per device — its person, whether
 * `GET /notifications/{seq}` would answer it, and what wake-rules.ts holds back for its level and quiet hours — and sent in
 * the order the changes were written. Answers how to stop.
 */
export function wakeDevices(options: {
  deps: ClientApiDeps;
  targets(): readonly PushTarget[];
  dispatch: PushDispatch;
  now?: () => Date;
}): () => void {
  const { deps, dispatch } = options;
  if (!dispatch.on) return () => {};
  let stopped = false;
  // Work already ended when the server starts woke nobody now; work that ends from here on wakes once, until it is reopened.
  const ended = new Set(deps.world.tasks().filter(task => ENDED.has(task.status)).map(task => task.id));
  let queue = Promise.resolve();
  const wake = async (line: ChangeLine): Promise<void> => {
    const now = options.now?.() ?? new Date(), chosen: { deviceId: string; push: DevicePush }[] = [], held: [string, WakeHold][] = [];
    let kind: string = line.type;
    for (const target of options.targets()) {
      if (!target.credential.scopes.includes("work:decide")) continue;
      const person = deps.person(target.credential.principalId);
      if (person === undefined) continue;
      const words = await notificationOf(callAs(deps, { credential: target.credential, person }, NOTIFICATION, { seq: line.seq }), line.seq);
      // Not this device's to be told of: nothing to send, and nothing to say about it.
      if (words === undefined) continue;
      kind = words.kind;
      // One rule (wake-rules.ts): the class, then what holds it back — an urgent item nothing, an ordinary one its agent's spent allowance.
      const spent = line.assigneeId !== undefined && deps.allowanceSpent?.(line.assigneeId) === true;
      const hold = heldBack(wakeClassOf(line, "urgent" in words ? words : undefined), target.push, now, spent);
      if (hold !== undefined) held.push([target.credential.id, hold]);
      else chosen.push({ deviceId: target.credential.id, push: target.push });
    }
    if (stopped) return;
    for (const [deviceId, hold] of held) dispatch.log.record(deviceId, { seq: line.seq, kind, outcome: hold });
    // Asked again just before sending: a device that stopped or ended while its words were worked out is not woken.
    const still = new Set(options.targets().map(target => target.push.token));
    const sending = chosen.filter(target => still.has(target.push.token));
    if (sending.length > 0) await dispatch.send(sending, line.seq, kind);
  };
  const unlisten = deps.world.changes.onAppend(line => {
    if (line.op !== "upsert" || (line.type !== "inbox" && line.type !== "work")) return;
    if (line.type === "work") {
      const task: Task | undefined = deps.world.tasks().find(row => row.id === line.id);
      if (task === undefined || !ENDED.has(task.status)) { ended.delete(line.id); return; }
      if (ended.has(line.id)) return;
      ended.add(line.id);
    }
    queue = queue.then(() => wake(line)).catch(error => deps.log(`push: change ${line.seq} woke nobody: ${error instanceof Error ? error.message : String(error)}`));
  });
  return () => { stopped = true; unlisten(); };
}
