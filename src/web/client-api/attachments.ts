/**
 * Files sent in a conversation (INV-2735): what `Message.attachments` names, opened the way a deliverable is (deliverables.ts).
 *
 * The page opens a file the agent sent by its path in the sandbox, which a phone may not; and a path is the file now, not the
 * one that was sent. So the host keeps a copy of each file as it is sent (host/tell.ts), in the deliverables' store under the
 * conversation's name, and this answers from that copy: a record, and a link to the bytes with the same rules as a deliverable's.
 * A file is read as its conversation is: whoever may read the conversation, while they may.
 */

import { inlineTypeOf } from "../../host/task-deliverables.ts";
import { attachmentOfId, conversationFor, conversationOfId } from "./conversations.ts";
import { linkRefusal, linkTo, sendFile } from "./deliverables.ts";
import { type Call, refuse } from "./frame.ts";

export function getAttachment(call: Call) {
  const id = String(call.params.id), named = attachmentOfId(id);
  if (named === undefined) return refuse("api-not-found");
  const found = conversationFor(call, named.conversationId);
  const bytes = named.sha256 === "" ? undefined : call.deps.files.sent(found.agent.id, found.conversation, named.sha256);
  if (bytes === undefined) return refuse("attachment-missing");
  return {
    id, conversationId: found.id, name: named.name, mimeType: inlineTypeOf(named.name) ?? "application/octet-stream", sizeBytes: bytes.length, sha256: named.sha256,
    ...linkTo(call, "attachments", id),
  };
}

export function downloadAttachment(call: Call) {
  const id = String(call.params.id), named = attachmentOfId(id), where = named === undefined ? undefined : conversationOfId(named.conversationId);
  // The link is the caller's, for as long as the caller may reach the agent whose conversation it is.
  const refused = where === undefined ? "api-not-found" : linkRefusal(call, id, person => call.deps.world.reachOf(person).agent(where.agentId));
  if (refused !== undefined) return refuse(refused);
  const bytes = named!.sha256 === "" ? undefined : call.deps.files.sent(where!.agentId, where!.conversation, named!.sha256);
  if (bytes === undefined) return refuse("attachment-missing");
  return sendFile(named!.name, named!.sha256, bytes);
}
