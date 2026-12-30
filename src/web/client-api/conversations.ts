/**
 * Conversations (docs/106 §4.2, docs/110 §2, INV-2214): what was said, as the page draws it, to a person who may reach the agent.
 *
 * A conversation is an agent's thread — `main`, an outside chat's, another — and a message is one entry the page draws of
 * it (web/transcript.ts `toDisplayEntries`, the page's own reading of the record), built here field by field. Never a prompt,
 * a tool's input or the words of a host note: a turn nobody typed is a `notice` by its label, a tool call is a step in words
 * (activity-phrase.ts, which shows the program and never the command), and a turn nobody asked for in this conversation (an
 * audit) is left out, as the page folds it away.
 *
 * Reach is the page's (reach.ts): a person reads the conversations of every agent in a box they may enter. A service token
 * reads none unless its view includes conversation text, and never writes (it has no `chat:write`).
 */

import { createHash } from "node:crypto";
import { receivedFiles, receivedId, type ReceivedFile } from "./received-files.ts";
import { messageFiles } from "../message-files.ts";
import { sidePointOf } from "../sidechat.ts";
import type { DisplayEntry } from "../transcript.ts";
import type { FileSource } from "../box-write.ts";
import type { SendMessage, SendResult } from "../send-message.ts";
import type { Locale } from "../../i18n/locale.ts";
import type { AgentFact, Call } from "./frame.ts";
import { refuse } from "./frame.ts";
import { routineOfConversation } from "../../host/routine-session.ts";
import { inlineTypeOf } from "../../host/task-deliverables.ts";
import { deliverableIdOf } from "./deliverables.ts";
import { apiTime } from "./times.ts";
import { tr } from "../../i18n/messages.ts";
import { decodeCursor, encodeCursor, limitOf, sightOf } from "./visibility.ts";

/** One live event of a conversation, as the stream sends it (chat.ts maps the page's events to these). */
export type LiveEvent =
  | { kind: "text"; delta: string; turnId?: string }
  | { kind: "step"; id?: string; turnId?: string; tool: string; input?: unknown; state: "started" | "ended"; ok?: boolean }
  | { kind: "turn"; state: "started" | "ended" | "failed" | "stopped"; turnId?: string }
  | { kind: "turn_snapshot"; activeTurnId?: string }
  | { kind: "sent"; id: string };

/** An upload waiting to be sent with a message: what was put where, for whom. */
export interface UploadRecord {
  id: string; personId: string; conversationId: string; name: string; path: string; mimeType: string; kind: "image" | "voice" | "file"; sizeBytes: number; expiresAt: number;
}

/** What the conversation operations read and do (mount.ts wires it to the registry, the bus and the page's send path). */
export interface ChatAccess {
  /** An agent's conversations: `main` always, then the rest, each with when it was last written. */
  conversations(agentId: string): readonly { id: string; lastAt?: string }[];
  firstLine(agentId: string, conversation: string): string | undefined;
  kindOf(conversation: string): "main" | "chat" | "other";
  running(agentId: string, conversation: string): boolean;
  activeTurnId(agentId: string, conversation: string): string | null;
  /** The `messageId`s of what a person sent here that the agent has not taken in yet (agents/not-read-yet.ts, INV-2386). */
  unread(agentId: string, conversation: string): readonly string[];
  /** The current context's number and what the page draws of it. */
  display(agentId: string, conversation: string): { epoch: number; entries: readonly DisplayEntry[] };
  /** The latest message somebody said in the current context (`messagesOf`), read again only when the record changed (INV-2708). */
  latest?(agentId: string, conversation: string): Record<string, unknown> | undefined;
  /** The page's own send path (send-message.ts). */
  send(input: SendMessage): Promise<SendResult>;
  /** The record of what was sent, with the device (`messages.jsonl`). */
  record(entry: import("./chat-access.ts").SentRecord): void;
  /** The page's Stop, recorded with who. */
  stop(agentId: string, by: string): void;
  sendNow(agentId: string, conversation: string, messageId: string, personId: string): boolean;
  /** Into the conversation's inbox in the agent's sandbox, as a chat's file goes: where it landed, or why not. */
  store(agentId: string, conversation: string, file: { name: string } & FileSource, personId: string | undefined): Promise<{ name: string; path: string } | "no-box" | "refused">;
  readInboxImage?(agentId: string, conversation: string, file: ReceivedFile): Promise<Buffer | undefined>;
  uploads: { put(record: UploadRecord): void; get(id: string): UploadRecord | undefined };
  /** Live events of one conversation; answers how to stop listening. */
  watch(agentId: string, conversation: string, listener: (event: LiveEvent) => void): () => void;
  /** Writes `conversation` and `message` change records for what was written since the ledger last said. */
  note(): void;
}

// --- ids ---------------------------------------------------------------------------------------

/** A conversation's id: the agent and its thread, opaque to a client. */
export const conversationIdOf = (agentId: string, conversation: string): string => `c_${Buffer.from(`${agentId}\n${conversation}`).toString("base64url")}`;

export function conversationOfId(id: string): { agentId: string; conversation: string } | undefined {
  if (!id.startsWith("c_")) return undefined;
  const [agentId, conversation, ...rest] = Buffer.from(id.slice(2), "base64url").toString("utf8").split("\n");
  return agentId && conversation && rest.length === 0 && conversationIdOf(agentId, conversation) === id ? { agentId, conversation } : undefined;
}

const tagOf = (conversationId: string): string => createHash("sha256").update(conversationId).digest("base64url").slice(0, 16);
/** A message's id: its conversation (a digest, so ids from two conversations never meet), its context, and its place there. */
export const messageIdOf = (conversationId: string, epoch: number, at: readonly [number, number]): string => `m_${tagOf(conversationId)}_${epoch}_${at[0]}_${at[1]}`;
function placeOf(conversationId: string, id: string): { epoch: number; at: [number, number] } | undefined {
  const match = /^m_([A-Za-z0-9_-]{16})_(\d{1,9})_(\d{1,9})_(\d{1,4})$/.exec(id);
  return match === null || match[1] !== tagOf(conversationId) ? undefined : { epoch: Number(match[2]), at: [Number(match[3]), Number(match[4])] };
}
const after = (a: readonly [number, number], b: readonly [number, number]): boolean => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

/**
 * A file sent in a conversation (INV-2735): its conversation, the digest of the copy kept as it was sent, and its name, opaque
 * to a client. The copy is looked for under that conversation's name only (task-deliverables.ts `sentFilesKey`), so an id made
 * up for a conversation the caller reads opens nothing sent in another. No digest: no copy was kept.
 */
export const attachmentIdOf = (conversationId: string, sha256: string, name: string): string => `at_${Buffer.from(`${conversationId}\n${sha256}\n${name}`).toString("base64url")}`;

export function attachmentOfId(id: string): { conversationId: string; sha256: string; name: string } | undefined {
  if (!id.startsWith("at_")) return undefined;
  const [conversationId = "", sha256 = "", ...rest] = Buffer.from(id.slice(3), "base64url").toString("utf8").split("\n");
  const name = rest.join("\n");
  return /^([0-9a-f]{64})?$/.test(sha256) && name !== "" && attachmentIdOf(conversationId, sha256, name) === id ? { conversationId, sha256, name } : undefined;
}

type SentFile = NonNullable<Extract<DisplayEntry, { kind: "text" }>["files"]>[number];
/** What `Message.attachments` says of one file: `unavailable`, and why, when there is no copy as it was sent — none was kept (sent before one was, or writing it failed), or it was let go or removed since (INV-2769). */
function attachmentOf(conversationId: string, file: SentFile) {
  const why = file.sha256 === undefined ? "not-kept" : file.copyGone;
  return {
    id: attachmentIdOf(conversationId, file.sha256 ?? "", file.name), name: file.name, mimeType: inlineTypeOf(file.name) ?? "application/octet-stream",
    ...(file.size !== undefined ? { sizeBytes: file.size } : {}), ...(file.deliverable !== undefined ? { deliverableId: deliverableIdOf(file.deliverable.task, file.deliverable.id) } : {}),
    ...(why !== undefined ? { unavailable: true, unavailableReason: why } : {}),
  };
}

// --- what the page draws, as messages -----------------------------------------------------------

type Built = { at: [number, number]; message: Record<string, unknown> };

/** The display entries as v1 messages, each with its place: entry, then the part of it (a tools entry is a steps line, cards and questions). */
export function messagesOf(conversationId: string, epoch: number, entries: readonly DisplayEntry[], locale: Locale, from = 0): Built[] {
  const built: Built[] = [];
  const add = (index: number, sub: number, fields: Record<string, unknown>) => {
    built.push({ at: [index, sub], message: { id: messageIdOf(conversationId, epoch, [index, sub]), conversationId, ...fields } });
  };
  // In a routine's own conversation (INV-2711), its brief and what the agent said in its runs are the routine's, marked so;
  // what a person wrote there is not.
  const target = conversationOfId(conversationId);
  const routine = routineOfConversation(target?.conversation ?? "");
  const ofRoutine = (person: boolean, source?: string) => (routine !== undefined && (!person || source === "routine") ? { routineId: routine } : {});
  for (let index = from; index < entries.length; index += 1) {
    const entry = entries[index]!;
    // A turn nobody asked for in this conversation: the page folds it away, and so does this.
    if (entry.background === true) continue;
    const at = "at" in entry && typeof entry.at === "string" && !Number.isNaN(Date.parse(entry.at)) ? { at: apiTime(entry.at) } : {};
    if (entry.kind === "text") {
      const from = entry.source !== undefined ? { from: entry.source } : {}, sent = entry.causedBy !== undefined && entry.causedBy.length > 0 ? { sentIds: [...entry.causedBy] } : {};
      const files = entry.files !== undefined && entry.files.length > 0
        ? { files: entry.files.map(file => file.name), attachments: entry.files.map(file => attachmentOf(conversationId, file)) } : {};
      const side = entry.sidePoint && target ? {
        sidePoint: entry.sidePoint,
        ...(entry.sidechats ? { sidechats: entry.sidechats.map(link => ({ conversationId: conversationIdOf(target.agentId, link.id), title: link.title })) } : {}),
      } : {};
      if (entry.role === "user") {
        const handed = entry.source === "routine" ? { text: entry.text, files: [] } : receivedFiles(entry.text);
        const uploads = handed.files.map((file, part) => ({
          id: receivedId(conversationId, epoch, index, part, file), name: file.name, mimeType: file.mimeType,
          ...(file.sizeBytes !== undefined ? { sizeBytes: file.sizeBytes } : {}),
          ...(!file.image ? { unavailable: true, unavailableReason: "not-kept" } : {}),
        }));
        const carried = uploads.length ? { files: uploads.map(file => file.name), attachments: uploads } : {};
        add(index, 0, { kind: "person", ...side, ...at, text: handed.text, ...from, ...sent, ...carried, ...ofRoutine(true, entry.source) });
      }
      else add(index, 0, { kind: "agent", ...side, ...at, text: entry.text, ...(entry.aside === true ? { aside: true } : {}), ...files, ...ofRoutine(false) });
    } else if (entry.kind === "peer") {
      entry.messages.forEach((said, sub) => { add(index, sub, { kind: "teammate", ...at, from: said.from, text: said.text }); });
    } else if (entry.kind === "trigger") {
      if (entry.internal !== true) add(index, 0, { kind: "notice", ...at, label: entry.label, text: entry.label });
    } else if (entry.kind === "status") {
      add(index, 0, { kind: "status", ...at, text: entry.text });
    } else if (entry.kind === "tools") {
      let sub = 0, steps: string[] = [];
      const flush = () => { if (steps.length > 0) add(index, sub++, { kind: "steps", ...at, steps }); steps = []; };
      for (const tool of entry.tools) {
        if (tool.surface !== undefined) {
          flush();
          const { surfaceId, title, messages, close } = tool.surface;
          add(index, sub++, { kind: "card", ...at, card: { surfaceId, ...(title !== undefined ? { title } : {}), a2ui: JSON.stringify(messages), ...(close === true ? { closed: true } : {}) } });
        } else if (tool.question !== undefined) {
          flush();
          const { question, options, fallback } = tool.question;
          add(index, sub++, { kind: "question", ...at, question: { question, ...(options !== undefined ? { options: [...options] } : {}), ...(fallback !== undefined ? { fallback } : {}) } });
        } else {
          steps.push(tool.phrase?.[locale] ?? tool.name);
        }
      }
      flush();
    }
  }
  return built;
}

// --- reading -------------------------------------------------------------------------------------

function visibleTarget(call: Call, id: string) {
  const named = conversationOfId(id);
  const sight = sightOf(call);
  const agent = named === undefined ? undefined : call.deps.world.agents().find(fact => fact.id === named.agentId);
  if (named === undefined || agent === undefined || !sight.agent(agent.id) || !sight.text) return refuse("api-not-found");
  return { id, agent, conversation: named.conversation };
}

/**
 * The conversation a path names, if the caller may read it; 404 otherwise, as one that does not exist. A fork's own conversation
 * is one too, read as its parent's is (INV-2710): never listed — the page shows it under its parent — and never written in.
 */
export function conversationFor(call: Call, id: string) {
  const found = visibleTarget(call, id);
  requireThread(call, found);
  return found;
}

function requireThread(call: Call, { agent, conversation }: ReturnType<typeof visibleTarget>) {
  const kept = call.deps.chat.conversations(agent.id).some(row => row.id === conversation);
  if (!kept && call.deps.forks?.isChild(agent.id, conversation) !== true) return refuse("api-not-found");
}

export function conversationOf(call: Call, agent: AgentFact, row: { id: string; lastAt?: string }) {
  const { chat } = call.deps, { person, credential } = call.caller!, kind = chat.kindOf(row.id);
  const point = sidePointOf(row.id);
  const first = kind === "main" ? undefined : chat.firstLine(agent.id, row.id)?.trim().slice(0, 120);
  return {
    id: conversationIdOf(agent.id, row.id), agentId: agent.id, agentName: agent.name, kind, title: first !== undefined && first !== "" ? first : kind === "main" ? agent.name : row.id,
    ...(row.lastAt !== undefined && !Number.isNaN(Date.parse(row.lastAt)) ? { updatedAt: apiTime(row.lastAt) } : {}), running: chat.running(agent.id, row.id),
    ...(point ? { sidePoint: point, mainConversationId: conversationIdOf(agent.id, "main") } : {}),
    ...unreadOf(chat.unread(agent.id, row.id)), canWrite: person.role !== "viewer" && credential.scopes.includes("chat:write"),
    ...(routineOfConversation(row.id) !== undefined ? { routineId: routineOfConversation(row.id) } : {}),
    ...readingOf(call, agent.id, row.id),
  };
}

/**
 * The caller's own unread in a conversation — the page's count (agent-facts.ts), for this person alone — and who said the latest
 * thing in it, in `Message`'s terms with one line saying what it was and never its words (INV-2708). A service token is nobody's
 * reader: it is told when the conversation last moved, never what is unread.
 */
function readingOf(call: Call, agentId: string, conversation: string) {
  const { credential, person } = call.caller!, facts = call.deps.unread?.forConversation(agentId, conversation, person.id), mine = credential.kind !== "service" ? facts : undefined;
  const said = call.deps.chat.latest?.(agentId, conversation);
  const files = Array.isArray(said?.files) ? said.files.length : 0;
  return {
    ...(mine !== undefined ? { hasUnread: mine.unreadCount > 0, unreadCount: mine.unreadCount, ...(mine.lastViewedAt !== undefined ? { lastViewedAt: apiTime(mine.lastViewedAt) } : {}) } : {}),
    ...(facts?.lastActivityAt !== undefined ? { lastActivityAt: apiTime(facts.lastActivityAt) } : {}),
    ...(said !== undefined ? {
      latest: {
        messageId: said.id, kind: said.kind, ...(said.from !== undefined ? { from: said.from } : {}), ...(said.at !== undefined ? { at: said.at } : {}),
        ...(sightOf(call).text ? { summary: files > 0 ? tr("api.latest.files", call.locale, { count: files }) : tr(`api.latest.${String(said.kind)}`, call.locale) } : {}),
      },
    } : {}),
  };
}

/** `POST /conversations/{id}/read`: the page's look, for the caller alone (INV-2708). A service token has no unread of its own. */
export function markConversationRead(call: Call) {
  const found = conversationFor(call, String(call.params.id));
  if (call.caller!.credential.kind === "service" || call.deps.unread === undefined) return refuse("api-not-found");
  call.deps.unread.markRead(found.agent.id, found.conversation, call.caller!.person.id);
  return conversationOf(call, found.agent, call.deps.chat.conversations(found.agent.id).find(row => row.id === found.conversation) ?? { id: found.conversation });
}

const unreadOf = (ids: readonly string[]) => (ids.length > 0 ? { unreadSentIds: [...ids] } : {});
const position = (value: unknown): value is [string, string] => Array.isArray(value) && value.length === 2 && value.every(part => typeof part === "string");
/** Newest first by when it was written, then by id: `[updatedAt or "", id]`. */
const before = (a: readonly [string, string], b: readonly [string, string]): boolean => a[0] > b[0] || (a[0] === b[0] && a[1] < b[1]);

export function listConversations(call: Call) {
  const sight = sightOf(call);
  const only = typeof call.params.agentId === "string" ? call.params.agentId : undefined;
  const filters = `conversations:${only ?? ""}`;
  // Conversation text is the whole of a conversation: a view without it lists none.
  const agents = sight.text ? call.deps.world.agents().filter(fact => !fact.hidden && sight.agent(fact.id) && (only === undefined || fact.id === only)) : [];
  const rows = agents.flatMap(agent => call.deps.chat.conversations(agent.id).map(row => ({ agent, row, key: [row.lastAt ?? "", conversationIdOf(agent.id, row.id)] as [string, string] })))
    .sort((a, b) => (before(a.key, b.key) ? -1 : 1));
  const from = decodeCursor(call.params.cursor, filters, position);
  const rest = from === undefined ? rows : rows.filter(row => before(from, row.key));
  const page = rest.slice(0, limitOf(call));
  return { items: page.map(entry => conversationOf(call, entry.agent, entry.row)), ...(rest.length > page.length ? { nextCursor: encodeCursor(page.at(-1)!.key, filters) } : {}) };
}

type Place = { d: "back" | "on"; e: number; p: [number, number] };
const isPlace = (value: unknown): value is Place => {
  const place = value as Place;
  return typeof value === "object" && value !== null && (place.d === "back" || place.d === "on") && Number.isSafeInteger(place.e) && Array.isArray(place.p) && place.p.length === 2 && place.p.every(Number.isSafeInteger);
};

export async function readableMessages(call: Call, checkRun: (call: Call, agent: AgentFact, conversation: string) => Promise<void>) {
  const found = visibleTarget(call, String(call.params.id));
  if (routineOfConversation(found.conversation) !== undefined) await checkRun(call, found.agent, found.conversation);
  else requireThread(call, found);
  return { id: found.id, ...call.deps.chat.display(found.agent.id, found.conversation) };
}

export async function listMessages(call: Call, checkRun: Parameters<typeof readableMessages>[1]) {
  const found = await readableMessages(call, checkRun);
  const { epoch, entries } = found;
  const all = messagesOf(found.id, epoch, entries, call.locale);
  const target = conversationOfId(found.id)!;
  const sight = call.caller!.credential.scopes.includes("files:read") ? sightOf(call) : undefined;
  const references = sight && messageFiles(sight.byId.values(), target.agentId, target.conversation, sight.task);
  const project = ({ message, at }: Built) => {
    if (message.kind !== "agent" || !references) return message;
    const fileReferences = references(entries[at[0]]!).map(({ href, name, task, id }) => ({ href, name, deliverableId: deliverableIdOf(task, id) }));
    return fileReferences.length ? { ...message, fileReferences } : message;
  };
  const limit = limitOf(call), filters = `messages:${found.id}:${typeof call.params.after === "string" ? call.params.after : ""}`;
  const cursor = decodeCursor(call.params.cursor, filters, isPlace);
  // A cursor from an earlier context: the list it was paging is no longer the one shown.
  if (cursor !== undefined && cursor.e !== epoch) return refuse("api-cursor-invalid");
  let from: [number, number] | undefined;
  if (typeof call.params.after === "string") {
    const place = placeOf(found.id, call.params.after);
    if (place === undefined) return refuse("api-param-invalid", { name: "after", why: "a message of this conversation" });
    // One from an earlier context: everything in this one came after it.
    from = place.epoch === epoch ? place.at : undefined;
  }
  if (cursor?.d === "on" || (cursor === undefined && typeof call.params.after === "string")) {
    const start = cursor?.p ?? from;
    const rest = start === undefined ? all : all.filter(row => after(row.at, start));
    const page = rest.slice(0, limit);
    return { items: page.map(project), ...(rest.length > page.length ? { nextCursor: encodeCursor({ d: "on", e: epoch, p: page.at(-1)!.at }, filters) } : {}) };
  }
  // Without `after`: the newest, and the cursor goes back.
  const older = cursor === undefined ? all : all.filter(row => after(cursor.p, row.at));
  const page = older.slice(Math.max(0, older.length - limit));
  return { items: page.map(project), ...(older.length > page.length ? { nextCursor: encodeCursor({ d: "back", e: epoch, p: page[0]!.at }, filters) } : {}) };
}
