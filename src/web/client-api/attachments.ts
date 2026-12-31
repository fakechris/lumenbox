/**
 * Files sent in a conversation (INV-2735): what `Message.attachments` names, opened the way a deliverable is (deliverables.ts).
 *
 * A path in the sandbox is the file now, not the one that was sent, and a phone may not open one. So the host keeps a copy of
 * each file as it is sent (host/tell.ts), in the deliverables' store under the conversation's name, and this answers from that
 * copy: a record, and a link to the bytes with the same rules as a deliverable's. The page opens the same copy (INV-2770).
 * A file is read as its conversation is: whoever may read the conversation, while they may.
 */

import { receivedImage } from "./received-files.ts";
import { inlineTypeOf } from "../../host/task-deliverables.ts";
import { attachmentOfId, conversationFor, conversationOfId } from "./conversations.ts";
import { linkRefusal, linkTo, sendFile } from "./deliverables.ts";
import { type Call, refuse } from "./frame.ts";

const inboxConversation = (id: string) => /^in_(c_[A-Za-z0-9_-]+)\./.exec(id)?.[1];

export async function getAttachment(call: Call) {
  const attachment = String(call.params.id), inbox = inboxConversation(attachment);
  if (inbox) {
    const credential = call.caller!.credential;
    if (credential.kind === "service" || !credential.scopes.includes("files:read")) return refuse("api-not-found");
    const image = await receivedImage(call, attachment, conversationFor(call, inbox));
    if (!image) return refuse("attachment-missing");
    const { file, bytes, sha256 } = image;
    return { id: attachment, conversationId: inbox, name: file.name, mimeType: file.mimeType, sizeBytes: bytes.length, sha256, ...linkTo(call, "attachments", attachment, sha256) };
  }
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

export async function downloadAttachment(call: Call) {
  const attachment = String(call.params.id), inbox = inboxConversation(attachment);
  if (inbox) {
    const where = conversationOfId(inbox);
    if (!where) return refuse("api-not-found");
    const refused = linkRefusal(call, attachment, person => call.deps.world.reachOf(person).agent(where.agentId));
    if (refused !== undefined) return refuse(refused);
    const agent = call.deps.world.agents().find(fact => fact.id === where.agentId);
    if (!agent) return refuse("api-not-found");
    const image = await receivedImage(call, attachment, { id: inbox, agent, conversation: where.conversation });
    const link = call.deps.files.links.get(String(call.params.link));
    if (!image || image.sha256 !== link?.sha256) return refuse("attachment-missing");
    return sendFile(image.file.name, image.sha256, image.bytes);
  }
  const id = String(call.params.id), named = attachmentOfId(id), where = named === undefined ? undefined : conversationOfId(named.conversationId);
  // The link is the caller's, for as long as the caller may reach the agent whose conversation it is.
  const refused = where === undefined ? "api-not-found" : linkRefusal(call, id, person => call.deps.world.reachOf(person).agent(where.agentId));
  if (refused !== undefined) return refuse(refused);
  const bytes = named!.sha256 === "" ? undefined : call.deps.files.sent(where!.agentId, where!.conversation, named!.sha256);
  if (bytes === undefined) return refuse("attachment-missing");
  return sendFile(named!.name, named!.sha256, bytes);
}
