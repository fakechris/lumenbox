/**
 * Writing in a conversation, its files and its live stream (docs/106 §4.2, docs/110 §2, INV-2214).
 *
 * A message is the page's (send-message.ts): the same checks, the same turn, the same echo into an outside chat. A card press
 * is the page's press line (show-ui-catalog.ts `actionText`) on the same path, so it continues the work its card was drawn for
 * or is refused. A message is not stepped up: it is words to the agent, and what the agent then does outside its box is asked
 * for on its own (`/inbox`, docs/106 §8.1).
 *
 * Retries: a message reaches the agent once for one `clientMessageId` within 24 hours, with or without `Idempotency-Key` — the
 * person, the conversation and that id name it, and the id the record gives it is made from them, so even past a day the
 * board's admission sees the same message twice and keeps one.
 *
 * Files go where a chat's files go: the conversation's `inbox` in the agent's sandbox (chat-files.ts), never into a box the
 * person may not enter. An upload is named by an id for 24 hours, in memory; a message names it and the agent is told where
 * it is, in the words a chat's files are named in (drop-files.ts). One home with the page's composer: conversation-uploads.ts.
 */

import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { activityPhrases } from "../../host/activity-phrase.ts";
import { isForkChild } from "../../host/pending-work.ts";
import { actionText } from "../../host/show-ui-catalog.ts";
import { type Call, Refused, refuse, stream } from "./frame.ts";
import { acceptUpload, attachedUploads, withAttachments } from "../conversation-uploads.ts";
import { type LiveEvent, conversationFor, conversationIdOf } from "./conversations.ts";
import type { ApiErrorCode } from "./schema.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";

/** Who did it, as the gate records it (inbox.ts): the person, and the device or token. */
const deciderOf = (call: Call): string => `user:${call.caller!.person.id} ${call.caller!.credential.kind === "device" ? "device" : "token"}:${call.caller!.credential.id}`;

/** A conversation the caller may write in: a driver's, and never a fork's, which only the turn that started it steers (INV-2710). */
export function writable(call: Call, id: string) {
  const found = conversationFor(call, id);
  if (isForkChild(found.conversation)) return refuse("fork-read-only");
  if (call.caller!.person.role === "viewer") return refuse("api-role-needed");
  return found;
}

/**
 * One message, once: the first answer for this person, conversation and `clientMessageId` is the answer for 24 hours, kept
 * where `Idempotency-Key` answers are kept (a refusal too, so a repeat is refused with the same words).
 */
export async function once(call: Call, conversationId: string, what: string, request: unknown, send: (messageId: string) => Promise<unknown>): Promise<unknown> {
  const clientMessageId = String(call.body.clientMessageId);
  const key = createHash("sha256").update(`${what}\n${call.caller!.person.id}\n${conversationId}\n${clientMessageId}`).digest("hex");
  const store = call.deps.idempotency, claim = store.claim(key, request);
  if (claim.kind === "conflict") return refuse("api-idempotency-conflict");
  if (claim.kind === "replay") {
    const { body } = await claim.reply;
    const refused = body as { refused?: ApiErrorCode; vars?: Record<string, string> };
    if (refused.refused !== undefined) throw new Refused(refused.refused, refused.vars ?? {});
    return body;
  }
  // The record's id for it, from what names it: the same message has the same id, whatever reaches the server twice.
  const messageId = `v1-${key.slice(0, 40)}`;
  try {
    const answer = await send(messageId);
    store.settle(key, { status: 200, body: answer });
    return answer;
  } catch (error) {
    store.settle(key, { status: error instanceof Refused ? 400 : 500, body: error instanceof Refused ? { refused: error.code, vars: error.vars } : { refused: "api-internal", vars: { requestId: call.requestId } } });
    throw error;
  }
}

/** The page's send path, its refusals in v1's words. */
export async function sendThrough(call: Call, found: { id: string; agent: { id: string }; conversation: string }, text: string, messageId: string, surfaceAction?: unknown) {
  const sent = await call.deps.chat.send({ agentId: found.agent.id, text, conversation: found.conversation, userId: call.caller!.person.id, personId: call.caller!.person.id,
    messageId, ...(call.sendReceipt ? { sendReceipt: call.sendReceipt } : {}), ...(surfaceAction !== undefined ? { surfaceAction } : {}) });
  if ("failed" in sent) throw new Error(`a message was not admitted: ${sent.failed}`);
  if ("refused" in sent) {
    if (sent.refused === "agent-unknown" || sent.refused === "sidechat-source") return refuse("api-not-found");
    if (sent.refused === "fork-read-only") return refuse("fork-read-only");
    if (sent.refused === "text-required") return refuse("api-param-invalid", { name: "text", why: "words" });
    return refuse(sent.refused as ApiErrorCode, sent.vars ?? {});
  }
  // The transcript and the board keep the person; the record says which device or token it came from (docs/106 §8.1).
  // The message is taken: a record that cannot be written is said to the operator and does not change the answer.
  const { person, credential } = call.caller!;
  try {
    call.deps.chat.record({
      messageId, clientMessageId: String(call.body.clientMessageId), agentId: found.agent.id, conversation: found.conversation, personId: person.id, personName: person.name,
      via: `${credential.kind === "device" ? "device" : "token"}:${credential.id}`, text, card: surfaceAction !== undefined,
    });
  } catch (error) {
    call.deps.log(`client api ${call.requestId}: message ${messageId} was taken and not recorded in messages.jsonl: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { messageId, clientMessageId: String(call.body.clientMessageId), conversationId: found.id, acceptedAt: apiTime(new Date().toISOString()) };
}

export function messageTarget(call: Call) { return writable(call, String(call.params.id)); }

export function sidechatTarget(call: Call) {
  const main = messageTarget(call);
  if (main.conversation !== "main") return refuse("api-not-found");
  if (!call.caller!.credential.scopes.includes("chat:read")) return refuse("api-scope-needed", { scope: "chat:read" });
  return main;
}

export async function startSidechat(call: Call) {
  const main = sidechatTarget(call);
  const { sidePoint, text } = call.body;
  return once(call, main.id, "sidechat", { sidePoint, text }, messageId => {
    const conversation = `sidechat-${String(sidePoint)}-${messageId}`;
    return sendThrough(call, { agent: main.agent, conversation, id: conversationIdOf(main.agent.id, conversation) }, String(text), messageId);
  });
}

export async function sendMessage(call: Call) {
  const found = messageTarget(call);
  const ids = call.body.attachmentIds;
  const files = attachedUploads(call.deps.chat.uploads, ids, call.caller!.person.id, found.id);
  if (files === "too-many") return refuse("api-param-invalid", { name: "attachmentIds", why: "at most 10 upload ids" });
  if (files === "unknown") return refuse("upload-unknown");
  // Words, or files with none (INV-2492): an empty message is refused below as the page refuses one (text-required).
  const text = withAttachments(String(call.body.text ?? ""), files);
  return once(call, found.id, "message", { text: call.body.text, attachmentIds: ids ?? [] }, messageId => sendThrough(call, found, text, messageId));
}

export async function sendCardAction(call: Call) {
  const found = writable(call, String(call.params.id));
  const { surfaceId, action, contextJson } = call.body as { surfaceId: string; action: string; contextJson?: string };
  let context: Record<string, unknown> | undefined;
  if (contextJson !== undefined) {
    try { context = JSON.parse(contextJson) as Record<string, unknown>; } catch { context = undefined; }
    if (context === undefined || context === null || typeof context !== "object" || Array.isArray(context)) return refuse("api-param-invalid", { name: "contextJson", why: "a JSON object" });
  }
  const text = actionText({ name: action, surfaceId, ...(context !== undefined ? { context } : {}) });
  return once(call, found.id, "card", { surfaceId, action, contextJson }, messageId => sendThrough(call, found, text, messageId, { surface: surfaceId, name: action }));
}

export function stopTurn(call: Call) {
  const found = writable(call, String(call.params.id));
  const running = call.deps.chat.running(found.agent.id, found.conversation);
  if (running) call.deps.chat.stop(found.agent.id, deciderOf(call));
  return { conversationId: found.id, stopped: running, at: apiTime(new Date().toISOString()) };
}

export function sendNow(call: Call) {
  const found = writable(call, String(call.params.id)), messageId = String(call.params.messageId);
  if (!call.deps.chat.sendNow(found.agent.id, found.conversation, messageId, call.caller!.person.id)) return refuse("api-not-found");
  return { messageId, conversationId: found.id };
}

export async function uploadFile(call: Call) {
  const found = writable(call, String(call.params.conversationId));
  const { bytes, type } = call.upload!;
  const record = await acceptUpload(call.deps.chat, {
    agentId: found.agent.id, conversation: found.conversation, conversationId: found.id, personId: call.caller!.person.id, name: String(call.params.name), type, bytes,
  });
  if ("refused" in record) {
    const { refused } = record;
    if (refused === "box-needs-update") throw new Error("the sandbox's daemon needs an update to take a file this size");
    return refuse(refused === "box-not-yours" ? "api-not-found" : refused);
  }
  return { id: record.id, conversationId: found.id, name: record.name, mimeType: type, kind: record.kind, sizeBytes: record.sizeBytes, expiresAt: apiTime(new Date(record.expiresAt).toISOString()) };
}

const PING_MS = 20_000;

/** A live event as the stream sends it: `kind`, and its payload in the field of that name. */
function frameOf(call: Call, event: LiveEvent, phrases: Map<string, string>): Record<string, unknown> {
  if (event.kind === "text") return { kind: "text", text: { delta: event.delta, ...(event.turnId ? { turnId: event.turnId } : {}) } };
  if (event.kind === "turn") return { kind: "turn", turn: { state: event.state, ...(event.turnId ? { turnId: event.turnId } : {}) } };
  if (event.kind === "turn_snapshot") return { kind: "turn_snapshot", turnSnapshot: event.activeTurnId ? { activeTurnId: event.activeTurnId } : {} };
  if (event.kind === "sent") return { kind: "sent", sent: { id: event.id } };
  // What a step is, in words that show the program and never the command; its end says the same words its start did.
  const phrase = (event.id !== undefined ? phrases.get(event.id) : undefined) ?? activityPhrases(event.tool, event.input)[call.locale];
  if (event.id !== undefined) { if (event.state === "started") phrases.set(event.id, phrase); else phrases.delete(event.id); }
  return { kind: "step", step: { phrase, state: event.state, ...(event.turnId ? { turnId: event.turnId } : {}), ...(event.state === "ended" ? { ok: event.ok !== false } : {}) } };
}

export function streamConversation(call: Call) {
  const found = conversationFor(call, String(call.params.id));
  return stream((_req, res, requestId) => {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-request-id": requestId, "x-accel-buffering": "no" });
    const write = (text: string): boolean => { if (res.writableEnded || res.destroyed) return false; res.write(text); return true; };
    const send = (event: Record<string, unknown>) => { if (!write(`event: ${String(event.kind)}\ndata: ${JSON.stringify(event)}\n\n`)) end(res); };
    // The person may still reach the agent: asked when the stream opens a turn and at each ping, not on every word.
    const mayRead = (): boolean => call.stillValid() && sightOf(call).agent(found.agent.id);
    const phrases = new Map<string, string>();
    write(": connected\n\n");
    const activeTurnId = call.deps.chat.activeTurnId(found.agent.id, found.conversation);
    const buffered: LiveEvent[] = [];
    let snapshotSent = false;
    const publish = (event: LiveEvent) => {
      if (!snapshotSent) { buffered.push(event); return; }
      if (event.kind === "turn" && event.state === "started" && !mayRead()) { end(res); return; }
      send(frameOf(call, event, phrases));
    };
    const unwatch = call.deps.chat.watch(found.agent.id, found.conversation, publish);
    // A message kept: what `/messages?after=` then reads.
    const unlisten = call.deps.world.changes.onAppend(line => {
      if (line.type === "message" && line.conversationId === found.id) send({ kind: "message", message: { id: line.id } });
    });
    const closed = call.deps.world.changes.onClose(() => end(res));
    const untrack = call.track(() => end(res));
    const ping = setInterval(() => { if (!mayRead() || !write(": ping\n\n")) end(res); }, PING_MS);
    ping.unref();
    let ended = false;
    function end(target: ServerResponse) {
      if (ended) return;
      ended = true;
      unwatch(); unlisten(); closed(); untrack(); clearInterval(ping);
      if (!target.writableEnded) target.end();
    }
    send(frameOf(call, { kind: "turn_snapshot", ...(activeTurnId ? { activeTurnId } : {}) }, phrases));
    snapshotSent = true;
    for (const event of buffered) publish(event);
    res.on("close", () => end(res));
    res.on("error", () => end(res));
  });
}
