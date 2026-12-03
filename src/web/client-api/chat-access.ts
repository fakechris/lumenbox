/**
 * What the conversation operations read and do, from the server's parts (mount.ts passes them): conversations and what the page
 * draws of them, the page's send path and Stop, a chat's files, and the page's events as they happen.
 *
 * Two things are made here from the page's events (server.ts `broadcast`):
 * - **the live stream** of one conversation: its words as they come, its steps, its turn starting and ending, a message taken —
 *   transient, to whoever has it on screen (`watch`);
 * - **change records** (`changes.jsonl`): a conversation that was sent in or written in is noted, and once its entries are read
 *   again each new message gets a `message` record, routed by its agent. A conversation the ledger has never named is noted
 *   once with no backlog of messages: a client fetches it whole. Never the words.
 */

import { randomUUID } from "node:crypto";
import type { AgentRegistry } from "../../agents/registry.ts";
import { MAIN_CONVERSATION, conversationIdFor } from "../../agents/registry.ts";
import { mayEnterBox } from "../../box/membership.ts";
import type { BoxEntry } from "../../box/boxes.ts";
import type { BoxClient } from "../../box/client.ts";
import { chatFilesRoot } from "../../host/prompt.ts";
import type { Messages } from "../../channels/messages.ts";
import type { FileSource } from "../box-write.ts";
import type { SendMessage, SendResult } from "../send-message.ts";
import type { DisplayEntry } from "../transcript.ts";
import type { ChangeLedger, ChangeLine } from "./change-ledger.ts";
import { type ChatAccess, type LiveEvent, type UploadRecord, conversationIdOf, messagesOf } from "./conversations.ts";

/** The server's side: mount.ts is handed it. */
export interface ChatWorld {
  send(input: SendMessage): Promise<SendResult>;
  /** The page's Stop for an agent's turn, recorded with who. */
  stop(agentId: string, by: string): void;
  sendNow(agentId: string, conversation: string, messageId: string, personId: string): boolean;
  /** Whether the agent is in a turn in this conversation now. */
  active(agentId: string, conversation: string): boolean;
  /** What a person sent that the agent has not taken in yet (agents/not-read-yet.ts). */
  unread(agentId: string, conversation: string): readonly { messageId: string }[];
  /** What the page draws of a conversation (transcript.ts `toDisplayEntries`, as `GET /api/transcript` reads it). */
  display(agentId: string, conversation: string): readonly DisplayEntry[];
  /** The outside chat a conversation belongs to, when it belongs to one. */
  chatKeyFor(conversation: string): string | undefined;
  /** The box an agent's chat files are on, and a chat's way of putting files there (chat-files.ts). */
  boxOf(agentId: string): { client: BoxClient | undefined; box: BoxEntry };
  receiveFiles(chatKey: string, files: ({ name: string } & FileSource)[], agent?: string, identity?: string): Promise<string[] | undefined>;
  /** The record of a message a person sent through the client API (`messages.jsonl`): with the device or token it came from. */
  record(entry: SentRecord): void;
}

/** A message sent through `/api/v1`, for the record: who, from which credential, where, and the words as sent. */
export interface SentRecord { messageId: string; clientMessageId: string; agentId: string; conversation: string; personId: string; personName: string; via: string; text: string; card: boolean }

/** A message sent through `/api/v1` as a line of `messages.jsonl` (channels/messages.ts), the record of what people sent through a door: this door is `client-api`. */
export function recordSent(messages: Pick<Messages, "admitted">, entry: SentRecord): void {
  messages.admitted({
    ...(entry.card ? { kind: "interaction" as const } : {}), id: entry.messageId, channel: "client-api", channelMessageId: entry.clientMessageId, chatKey: `client-api:${entry.agentId}`,
    identity: entry.personId, senderLabel: entry.personName, conversationKey: entry.conversation, receivedAt: new Date().toISOString(), text: entry.text, via: entry.via,
  });
}

/** The page's events this reads; any other is passed by. */
type PageEvent = { type: string; agentId?: string; conversation?: string; delta?: unknown; tool?: unknown; input?: unknown; toolUseId?: unknown; isError?: unknown; messageId?: unknown };

const NOTE_MS = 2_000;
/** Events after which a conversation's record may have grown. */
const WRITES = new Set(["prompt", "steered", "turn_started", "turn_finished", "tool_end", "told", "aborted"]);

export function chatAccess(world: ChatWorld, registry: Pick<AgentRegistry, "listConversations" | "conversationFirstLine" | "contextStore">, changes: ChangeLedger, log: (line: string) => void) {
  const watchers = new Map<string, Set<(event: LiveEvent) => void>>();
  /** Open turn identities, indexed by agent and actual conversation. */
  const open = new Map<string, Map<string, string>>();
  const dirty = new Set<string>(), sentIn = new Set<string>();
  const keyOf = (agentId: string, conversation: string) => `${agentId}\n${conversation}`;
  const uploads = new Map<string, UploadRecord>();
  // The ledger's last word on each conversation: read once, then kept as it is written.
  const last = new Map<string, ChangeLine>(changes.lastOf("conversation"));

  const tell = (agentId: string, conversation: string, event: LiveEvent) => {
    for (const listener of watchers.get(keyOf(agentId, conversation)) ?? []) {
      try { listener(event); } catch (error) { log(`conversation stream: ${error instanceof Error ? error.message : String(error)}`); }
    }
  };

  function live(event: PageEvent): void {
    const agentId = event.agentId;
    if (typeof agentId !== "string") return;
    // Interruptions name their conversation; a failure still closes the agent's open turns.
    if (event.type === "turn_interrupted") {
      const conversation = typeof event.conversation === "string" && event.conversation !== "" ? event.conversation : undefined;
      if (conversation === undefined) return;
      const turns = open.get(agentId);
      const turnId = turns?.get(conversation);
      if (turnId !== undefined) tell(agentId, conversation, { kind: "turn", state: "stopped", turnId });
      turns?.delete(conversation);
      if (turns?.size === 0) open.delete(agentId);
      dirty.add(keyOf(agentId, conversation));
      return;
    }
    if (event.type === "turn_failed") {
      for (const [conversation, turnId] of open.get(agentId) ?? []) {
        tell(agentId, conversation, { kind: "turn", state: "failed", turnId });
        dirty.add(keyOf(agentId, conversation));
      }
      open.delete(agentId);
      return;
    }
    const conversation = typeof event.conversation === "string" && event.conversation !== "" ? event.conversation : MAIN_CONVERSATION;
    if (WRITES.has(event.type)) {
      const key = keyOf(agentId, conversation);
      // A conversation the ledger has not named yet is named now, before this event's writes, so they come as messages.
      if (!last.has(conversationIdOf(agentId, conversation))) noteOne(key, false);
      dirty.add(key);
    }
    const turns = open.get(agentId) ?? new Map<string, string>();
    if (event.type === "turn_started") {
      const turnId = randomUUID();
      turns.set(conversation, turnId);
      open.set(agentId, turns);
      tell(agentId, conversation, { kind: "turn", state: "started", turnId });
    }
    else if (event.type === "turn_finished" || event.type === "aborted") {
      const turnId = turns.get(conversation);
      turns.delete(conversation);
      if (turns.size === 0) open.delete(agentId);
      tell(agentId, conversation, { kind: "turn", state: event.type === "aborted" ? "stopped" : "ended", ...(turnId ? { turnId } : {}) });
    }
    else if (event.type === "text" && typeof event.delta === "string") {
      const turnId = turns.get(conversation);
      tell(agentId, conversation, { kind: "text", delta: event.delta, ...(turnId ? { turnId } : {}) });
    }
    else if (event.type === "tool_start" || event.type === "tool_end") {
      tell(agentId, conversation, {
        kind: "step", tool: String(event.tool ?? "tool"), state: event.type === "tool_start" ? "started" : "ended", ...(typeof event.toolUseId === "string" ? { id: event.toolUseId } : {}),
        ...(turns.get(conversation) ? { turnId: turns.get(conversation) } : {}),
        ...(event.type === "tool_start" ? { input: event.input } : { ok: event.isError !== true }),
      });
    } else if (event.type === "prompt" && typeof event.messageId === "string") {
      sentIn.add(keyOf(agentId, conversation));
      tell(agentId, conversation, { kind: "sent", id: event.messageId });
    }
  }

  /** What was written since the ledger last said, per conversation touched: its record, and a record per new message. */
  function note(): void {
    for (const key of [...dirty]) { dirty.delete(key); noteOne(key, sentIn.delete(key)); }
  }
  function noteOne(key: string, sent: boolean): void {
    const [agentId, conversation] = key.split("\n") as [string, string];
    try {
      const id = conversationIdOf(agentId, conversation), epoch = registry.contextStore(agentId, conversation).current().epoch;
      const entries = world.display(agentId, conversation), through = `${epoch}:${entries.length}`, before = last.get(id);
      if (before !== undefined && before.through === through && !sent) return;
      if (before !== undefined) {
        const [was, length] = (before.through ?? "0:0").split(":").map(Number) as [number, number];
        for (const row of messagesOf(id, epoch, entries, "en", was === epoch ? length : 0)) changes.append({ type: "message", id: String(row.message.id), op: "upsert", assigneeId: agentId, conversationId: id });
      }
      last.set(id, changes.append({ type: "conversation", id, op: "upsert", assigneeId: agentId, through }));
    } catch (error) {
      log(`conversation changes: ${conversation} of ${agentId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const timer = setInterval(note, NOTE_MS);
  timer.unref();

  const access: ChatAccess = {
    conversations: agentId => registry.listConversations(agentId),
    firstLine: (agentId, conversation) => registry.conversationFirstLine(agentId, conversation),
    kindOf: conversation => (conversation === MAIN_CONVERSATION ? "main" : world.chatKeyFor(conversation) !== undefined ? "chat" : "other"),
    running: (agentId, conversation) => world.active(agentId, conversation),
    activeTurnId: (agentId, conversation) => open.get(agentId)?.get(conversation) ?? null,
    unread: (agentId, conversation) => world.unread(agentId, conversation).map(row => row.messageId),
    display: (agentId, conversation) => ({ epoch: registry.contextStore(agentId, conversation).current().epoch, entries: world.display(agentId, conversation) }),
    send: input => world.send(input),
    record: entry => world.record(entry),
    stop: (agentId, by) => world.stop(agentId, by),
    sendNow: (agentId, conversation, messageId, personId) => world.sendNow(agentId, conversation, messageId, personId),
    store: async (agentId, conversation, file, personId) => {
      const { client, box } = world.boxOf(agentId);
      if (client === undefined) return "no-box";
      if (!mayEnterBox(box, personId)) return "refused";
      // Where a chat's file goes, under a name that never overwrites (chat-files.ts): the conversation's inbox in the agent's box.
      const saved = (await world.receiveFiles(conversation, [file], agentId, personId))?.[0];
      if (saved === undefined) return "refused";
      const name = saved.replace(/^inbox\//, "");
      return { name, path: `${chatFilesRoot(conversationIdFor(conversation), box)}/inbox/${name}` };
    },
    uploads: {
      put: record => { const now = Date.now(); for (const [id, kept] of uploads) if (kept.expiresAt < now) uploads.delete(id); uploads.set(record.id, record); },
      get: id => uploads.get(id),
    },
    watch: (agentId, conversation, listener) => {
      const key = keyOf(agentId, conversation), set = watchers.get(key) ?? new Set();
      set.add(listener);
      watchers.set(key, set);
      return () => { set.delete(listener); if (set.size === 0) watchers.delete(key); };
    },
    note,
  };
  return { access, live, close: () => { clearInterval(timer); watchers.clear(); } };
}
