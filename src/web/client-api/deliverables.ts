/**
 * Deliverables (docs/106 §4.2 Results, INV-2214): a file an agent handed over for a piece of work, as the host copied it at that
 * moment (host/task-deliverables.ts), never the sandbox's file now.
 *
 * `GET /deliverables/{id}` answers on work the caller may read — the same sight as `GET /work/{id}` — with a link to the bytes.
 * The link is what a phone's viewer or player opens, and such a thing cannot add a header: so it is a credential in an address,
 * and kept short and narrow. A random secret held in this process's memory (a restart forgets every link), for one file, for
 * five minutes, answered only while the credential that asked still works and its person may still read the work. It is
 * not single-use: a player asks for a recording more than once. Asked again with more than a minute left, the same link.
 * A file sent in a conversation (attachments.ts) is linked to by the same rules.
 */

import { randomBytes } from "node:crypto";
import type { Task } from "../../host/tasks.ts";
import type { TaskDeliverable } from "../../host/task-deliverables.ts";
import { inlineTypeOf } from "../../host/task-deliverables.ts";
import { DOCKER_WORK } from "../../host/box-paths.ts";
import { deliveredWhere } from "../../host/delivered-files.ts";
import { type Call, type ClientPerson, refuse, stream } from "./frame.ts";
import { apiTime } from "./times.ts";
import { sightOf } from "./visibility.ts";

/** How long a download link works. */
export const LINK_TTL_MS = 5 * 60_000;

/** A download link: `deliverableId` is the one file it opens, a deliverable's id or an attachment's (attachments.ts). */
export interface DeliverableLink { secret: string; deliverableId: string; credentialId: string; personId: string; expiresAt: number; service: boolean; sha256?: string }

/** What the deliverable operations read (mount.ts wires it). */
export interface FileAccess {
  /** The kept copy of a deliverable; undefined when it is missing or does not match its digest. */
  bytes(task: Task, item: TaskDeliverable): Buffer | undefined;
  /** The copy of a file as it was sent in a conversation (task-deliverables.ts `sentFilesKey`); likewise. */
  sent(agentId: string, conversation: string, sha256: string): Buffer | undefined;
  links: { put(link: DeliverableLink): void; get(secret: string): DeliverableLink | undefined; find(credentialId: string, deliverableId: string): DeliverableLink | undefined };
  /** Whether the credential with this id still works (not revoked, not ended, not expired). */
  live(credentialId: string): boolean;
}

/** A deliverable's id: its work and its place there, opaque to a client. */
export const deliverableIdOf = (taskId: string, itemId: string): string => `dl_${Buffer.from(`${taskId}\n${itemId}`).toString("base64url")}`;

function deliverableOf(call: Call, id: string): { task: Task; item: TaskDeliverable } | undefined {
  if (!id.startsWith("dl_")) return undefined;
  const [taskId, itemId, ...rest] = Buffer.from(id.slice(3), "base64url").toString("utf8").split("\n");
  if (!taskId || !itemId || rest.length > 0 || deliverableIdOf(taskId, itemId) !== id) return undefined;
  const task = call.deps.world.tasks().find(row => row.id === taskId);
  const item = task?.deliverables?.find(entry => entry.id === itemId);
  return task === undefined || item === undefined ? undefined : { task, item };
}

/** What `Work.deliverables` lists: every delivery, with where the file is so a client lists the deliveries of one file as its versions (INV-2740). */
export function deliverableRefs(task: Task) {
  return (task.deliverables ?? []).map(item => ({
    id: deliverableIdOf(task.id, item.id), name: item.name, path: deliveredWhere(item, DOCKER_WORK), sizeBytes: item.size, ...(item.note !== "" ? { note: item.note } : {}), at: apiTime(item.at),
  }));
}

export function getDeliverable(call: Call) {
  const id = String(call.params.id);
  const found = deliverableOf(call, id);
  if (found === undefined || !sightOf(call).task(found.task)) return refuse("api-not-found");
  const { task, item } = found;
  return {
    id, workId: task.id, name: item.name, mimeType: inlineTypeOf(item.name) ?? "application/octet-stream", sizeBytes: item.size, sha256: item.sha256,
    ...(item.note !== "" ? { note: item.note } : {}), at: apiTime(item.at), ...linkTo(call, "deliverables", id),
  };
}

/** A link to one file's bytes, for the caller: the same one while it has more than a minute left, so asking again answers the same (and `If-None-Match` works); then a new one. */
export function linkTo(call: Call, route: "deliverables" | "attachments", id: string, sha256?: string): { url: string; urlExpiresAt: string } {
  const kept = call.deps.files.links.find(call.caller!.credential.id, id);
  const link: DeliverableLink = kept !== undefined && kept.sha256 === sha256 && kept.expiresAt - Date.now() > 60_000 ? kept
    : {
      secret: randomBytes(32).toString("base64url"), deliverableId: id, credentialId: call.caller!.credential.id, personId: call.caller!.person.id,
      expiresAt: Date.now() + LINK_TTL_MS, ...(sha256 === undefined ? {} : { sha256 }), service: call.caller!.credential.kind === "service",
    };
  if (link !== kept) call.deps.files.links.put(link);
  return { url: `/api/v1/${route}/${encodeURIComponent(id)}/content?link=${link.secret}`, urlExpiresAt: apiTime(new Date(link.expiresAt).toISOString()) };
}

/**
 * Whether the link a download names opens this file now: in time, its credential still working, its person still holding it
 * (a service token reads for its Admin while they are one, here as at the frame, frame.ts `authenticate`), and — asked again at
 * every use — still able to read what the file belongs to (`reaches`). Otherwise the refusal.
 */
export function linkRefusal(call: Call, id: string, reaches: (person: ClientPerson) => boolean): "api-not-found" | "link-expired" | undefined {
  const link = call.deps.files.links.get(String(call.params.link));
  if (link === undefined || link.deliverableId !== id) return "api-not-found";
  const person = call.deps.person(link.personId);
  const holds = person !== undefined && !(link.service && person.role !== "admin");
  return link.expiresAt <= Date.now() || !holds || !call.deps.files.live(link.credentialId) || !reaches(person) ? "link-expired" : undefined;
}

/** A kept file's bytes: shown in place only when a client may show its type, its digest in a header, never cached. */
export function sendFile(name: string, sha256: string, bytes: Buffer) {
  const inline = inlineTypeOf(name), ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  return stream((_req, res, requestId) => {
    res.writeHead(200, {
      "content-type": inline ?? "application/octet-stream", "content-length": bytes.length, "x-content-type-options": "nosniff", "x-content-sha256": sha256,
      "content-disposition": `${inline !== undefined ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "no-store", "x-request-id": requestId,
    });
    res.end(bytes);
  });
}

export function downloadDeliverable(call: Call) {
  const id = String(call.params.id);
  const found = deliverableOf(call, id);
  // The link is the caller's, for as long as the caller may read the work.
  const refused = found === undefined ? "api-not-found" : linkRefusal(call, id, person => call.deps.world.reachOf(person).task(found.task));
  if (refused !== undefined) return refuse(refused);
  const bytes = call.deps.files.bytes(found!.task, found!.item);
  if (bytes === undefined) return refuse("deliverable-missing");
  return sendFile(found!.item.name, found!.item.sha256, bytes);
}
