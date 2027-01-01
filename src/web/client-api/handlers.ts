/**
 * What each `/api/v1` operation answers: a resource of `schema.ts`, built field by field from
 * what the server knows. Never an internal object passed through — a field the schema does not
 * name never reaches a client, and the contract tests check that on every answer.
 */

import { getAgent, listAgents, pauseAgent, resumeAgent } from "./agents.ts";
import { listBoxes } from "./boxes.ts";
import { checkJoinRequest, deleteDevice, exchangeOAuthCode, listAuthProviders, listDevices, pairDevice, refreshDeviceToken, signOutDevice, startOAuth } from "./auth.ts";
import { messageTarget, sidechatTarget, startSidechat, sendCardAction, sendMessage, sendNow, stopTurn, streamConversation, uploadFile } from "./chat.ts";
import { listConversations, listMessages, markConversationRead, readableMessages } from "./conversations.ts";
import { downloadDeliverable, getDeliverable } from "./deliverables.ts";
import { downloadAttachment, getAttachment } from "./attachments.ts";
import { authorizeDesktopClipboard, issueDesktopTicket, useDesktopClipboard } from "./desktops.ts";
import { exportMessages } from "../message-export.ts";
import { refuse, type Call, type Handlers } from "./frame.ts";
import { allowInboxItems, answerInboxItem, decideApproval, decideWork, listInbox } from "./inbox.ts";
import { authorizeInboxReply, getInboxReply, recoverInboxReply } from "./inbox-replies.ts";
import { getInboxReceipt, listInboxReceipts } from "./receipts.ts";
import { clearDevicePush, getNotification, getPushDiagnostics, setDevicePush, testDevicePush } from "./push.ts";
import { cancelFork, getFork, listConversationForks, listWorkForks } from "./forks.ts";
import { getLedgerEvent, listEventLedger, listRoutineRuns, listRoutines, requireRunLink, updateRoutine } from "./ledgers.ts";
import { listSkills, listTemplates, startConversation, startTarget } from "./start.ts";
import { meOf } from "./me.ts";
import { describePairingCode, installationOf } from "./pairing-code.ts";
import { getBoard, getWork, listWork, listWorkHistory } from "./work.ts";
import { getChanges, streamEvents } from "./sync.ts";
import { API_VERSION, OPERATIONS, type Operation } from "./schema.ts";

export const HANDLERS: Handlers = {
  listAgents, getAgent, pauseAgent, resumeAgent, listBoxes, listWork, getWork, listWorkHistory, getBoard, getChanges, streamEvents,
  listAuthProviders, startOAuth, exchangeOAuthCode, checkJoinRequest, describePairingCode, pairDevice, refreshDeviceToken, signOutDevice, listDevices, deleteDevice, setDevicePush, clearDevicePush, getPushDiagnostics, testDevicePush,
  listInbox, listInboxReceipts, getInboxReceipt, decideApproval, allowInboxItems, answerInboxItem, decideWork, getNotification, listEventLedger, getLedgerEvent, listRoutineRuns,
  listConversationForks, listWorkForks, getFork, cancelFork,
  getInboxReply, recoverInboxReply: Object.assign(recoverInboxReply, { authorize: authorizeInboxReply }),
  async exportMessages(call) {
    call.reauthorize();
    const { credential } = call.caller!;
    if (!credential.scopes.includes("files:read")) return refuse("api-scope-needed", { scope: "files:read" });
    if (credential.kind !== "device") return refuse("api-role-needed");
    const ids = call.body.messageIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || new Set(ids).size !== ids.length) {
      return refuse("api-param-invalid", { name: "messageIds", why: "1–50 distinct IDs" });
    }
    const { id, epoch, entries } = await readableMessages(call, requireRunLink);
    if (!call.stillValid()) return refuse("access-removed");
    return exportMessages(id, epoch, entries, ids) ?? refuse("api-not-found");
  },
  listConversations, listMessages: call => listMessages(call, requireRunLink), markConversationRead,
  startSidechat: Object.assign(startSidechat, { authorize: sidechatTarget, traceAccess: sidechatTarget }),
  sendMessage: Object.assign(sendMessage, { traceAccess: messageTarget }), sendNow, sendCardAction, stopTurn, streamConversation, uploadFile,
  startConversation: Object.assign(startConversation, { traceAccess: startTarget }), listTemplates, listSkills, listRoutines, updateRoutine,
  getDeliverable, downloadDeliverable, getAttachment, downloadAttachment, issueDesktopTicket, desktopClipboard: Object.assign(useDesktopClipboard, { authorize: authorizeDesktopClipboard }),

  getMeta: call => metaOf(call, OPERATIONS),
  getMe: meOf,
};

export function metaOf({ deps }: Call, operations: readonly Operation[]) {
  return {
    api: API_VERSION,
    server: deps.version,
    build: { version: deps.version, commit: deps.buildCommit || "unknown" },
    installation: installationOf(deps),
    capabilities: operations.filter(operation => operation.tier === "stable").map(operation => operation.operationId),
    preview: operations.filter(operation => (operation.tier as string) === "preview").map(operation => operation.operationId),
  };
}
