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
 * device, so nobody is woken for what they cannot read. What goes to the gateway is `{ to, connId, seq }`
 * (push-gateway/host-dispatch.ts) and nothing else.
 */

import type { Task } from "../../host/tasks.ts";
import { tr } from "../../i18n/messages.ts";
import { isWithinQuietHours, knownTimeZone, sendWakes, type WakeTarget } from "../../push-gateway/host-dispatch.ts";
import type { DevicePush } from "../device-credentials.ts";
import { lastReport } from "../task-board-record.ts";
import type { ChangeLine } from "./change-ledger.ts";
import { type Call, type ClientApiDeps, callAs, refuse } from "./frame.ts";
import { inboxOf } from "./inbox.ts";
import { ENDED_WORK_STATES, OPERATIONS, type Operation } from "./schema.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";
import type { ClientCredential } from "../mcp-tokens.ts";

/** What the push operations read and do (mount.ts wires it to the device store). */
export interface PushAccess {
  set(deviceId: string, push: Omit<DevicePush, "updatedAt">): DevicePush | undefined;
  clear(deviceId: string): boolean;
}

const ENDED: ReadonlySet<string> = new Set(ENDED_WORK_STATES);
const NOTIFICATION = OPERATIONS.find(operation => operation.operationId === "getNotification") as Operation;

/** The device asking, or a refusal: only a device is woken. */
function deviceOf(call: Call): string {
  const { credential } = call.caller!;
  return credential.kind === "device" ? credential.id : refuse("device-credential-needed");
}

const pushOf = (deviceId: string, push: DevicePush) => ({
  deviceId, connId: push.connId, level: push.level,
  ...(push.quiet !== undefined ? { quietFrom: push.quiet.from, quietUntil: push.quiet.until, timeZone: push.quiet.timeZone } : {}),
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

/** The words for change `seq`, for the caller, while what it is about still concerns them; undefined otherwise. */
export async function notificationOf(call: Call, seq: number) {
  const found = call.deps.world.changes.after(seq - 1);
  const line = found.reset ? undefined : found.lines.find(entry => entry.seq === seq);
  if (line === undefined || line.op !== "upsert") return undefined;
  if (line.type === "inbox") {
    // Only if it still waits on this person: a push for somebody else's item, or one already answered, says nothing.
    const item = (await inboxOf(call)).find(entry => entry.id === line.id);
    return item === undefined ? undefined : { seq, itemId: item.id, kind: item.kind, title: item.title, body: item.detail, at: apiTime(line.at) };
  }
  if (line.type !== "work") return undefined;
  // Work the person asked for, while it is still ended and they may still read it.
  const task = call.deps.world.tasks().find(row => row.id === line.id);
  if (task === undefined || !ENDED.has(task.status) || task.requester !== call.caller!.person.id || !sightOf(call).task(task)) return undefined;
  const summary = lastReport(task)?.note?.trim();
  return {
    seq, itemId: task.id, kind: "work", title: task.title, body: summary !== undefined && summary !== "" ? summary.slice(0, 200) : tr(`api.notification.work.${task.status}`, call.locale),
    at: apiTime(line.at), work: { id: task.id, state: task.status },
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
 * Wakes devices as the change ledger is written: a new item waiting on somebody (`inbox` upsert), and work reaching its end
 * (`work` upsert of work now done or dropped that was not before). Each wake is decided per device — its person, its level,
 * its quiet hours, and whether `GET /notifications/{seq}` would answer it — and sent in the order the changes were written.
 * Answers how to stop.
 */
export function wakeDevices(options: {
  deps: ClientApiDeps;
  targets(): readonly PushTarget[];
  /** The gateway's origin; undefined: push is off (no gateway, or one that could not be read). */
  gateway: string | undefined;
  /** The gateway said these capabilities are gone (`DeviceNotRegistered`). */
  gone(token: string): void;
  log(line: string): void;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}): () => void {
  const { deps, gateway } = options;
  if (gateway === undefined) return () => {};
  // Once stopped, a wake still being decided sends nothing and changes nothing: the store may be another server's by then.
  let stopped = false;
  // Work already ended when the server starts woke nobody now; work that ends from here on wakes once, until it is reopened.
  const ended = new Set(deps.world.tasks().filter(task => ENDED.has(task.status)).map(task => task.id));
  let queue = Promise.resolve();
  const wake = async (line: ChangeLine, completion: boolean): Promise<void> => {
    const now = options.now?.() ?? new Date(), chosen: WakeTarget[] = [];
    for (const target of options.targets()) {
      if (completion && target.push.level !== "needs-you-and-completions") continue;
      if (isWithinQuietHours(target.push.quiet, now) || !target.credential.scopes.includes("work:decide")) continue;
      const person = deps.person(target.credential.principalId);
      if (person === undefined) continue;
      if ((await notificationOf(callAs(deps, { credential: target.credential, person }, NOTIFICATION, { seq: line.seq }), line.seq)) !== undefined) {
        chosen.push({ token: target.push.token, connId: target.push.connId });
      }
    }
    // Asked again just before sending: a device that stopped or ended while its words were worked out is not woken.
    const still = new Set(options.targets().map(target => target.push.token));
    const sending = chosen.filter(target => still.has(target.token));
    if (sending.length === 0 || stopped) return;
    await sendWakes(gateway, sending, line.seq, { gone: token => { if (!stopped) options.gone(token); }, ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}) });
  };
  const unlisten = deps.world.changes.onAppend(line => {
    if (line.op !== "upsert" || (line.type !== "inbox" && line.type !== "work")) return;
    if (line.type === "work") {
      const task: Task | undefined = deps.world.tasks().find(row => row.id === line.id);
      if (task === undefined || !ENDED.has(task.status)) { ended.delete(line.id); return; }
      if (ended.has(line.id)) return;
      ended.add(line.id);
    }
    queue = queue.then(() => wake(line, line.type === "work")).catch(error => options.log(`push: change ${line.seq} woke nobody: ${error instanceof Error ? error.message : String(error)}`));
  });
  return () => { stopped = true; unlisten(); };
}
