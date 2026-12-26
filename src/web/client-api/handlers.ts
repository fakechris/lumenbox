/**
 * What each `/api/v1` operation answers: a resource of `schema.ts`, built field by field from
 * what the server knows. Never an internal object passed through — a field the schema does not
 * name never reaches a client, and the contract tests check that on every answer.
 */

import { getAgent, listAgents, pauseAgent, resumeAgent } from "./agents.ts";
import { listBoxes } from "./boxes.ts";
import { deleteDevice, exchangeOAuthCode, listAuthProviders, listDevices, pairDevice, refreshDeviceToken, signOutDevice, startOAuth } from "./auth.ts";
import { messageTarget, sendCardAction, sendMessage, sendNow, stopTurn, streamConversation, uploadFile } from "./chat.ts";
import { listConversations, listMessages, markConversationRead } from "./conversations.ts";
import { downloadDeliverable, getDeliverable } from "./deliverables.ts";
import { downloadAttachment, getAttachment } from "./attachments.ts";
import { authorizeDesktopClipboard, issueDesktopTicket, useDesktopClipboard } from "./desktops.ts";
import type { Handlers } from "./frame.ts";
import { allowInboxItems, answerInboxItem, decideApproval, decideWork, listInbox } from "./inbox.ts";
import { authorizeInboxReply, getInboxReply, recoverInboxReply } from "./inbox-replies.ts";
import { getInboxReceipt, listInboxReceipts } from "./receipts.ts";
import { clearDevicePush, getNotification, getPushDiagnostics, setDevicePush, testDevicePush } from "./push.ts";
import { cancelFork, getFork, listConversationForks, listWorkForks } from "./forks.ts";
import { getLedgerEvent, listEventLedger, listRoutineRuns, listRoutines, requireRunLink, updateRoutine } from "./ledgers.ts";
import { listSkills, listTemplates, startConversation, startTarget } from "./start.ts";
import { meOf } from "./me.ts";
import { getBoard, getWork, listWork, listWorkHistory } from "./work.ts";
import { getChanges, streamEvents } from "./sync.ts";
import { API_VERSION, OPERATIONS } from "./schema.ts";

export const HANDLERS: Handlers = {
  listAgents, getAgent, pauseAgent, resumeAgent, listBoxes, listWork, getWork, listWorkHistory, getBoard, getChanges, streamEvents,
  listAuthProviders, startOAuth, exchangeOAuthCode, pairDevice, refreshDeviceToken, signOutDevice, listDevices, deleteDevice, setDevicePush, clearDevicePush, getPushDiagnostics, testDevicePush,
  listInbox, listInboxReceipts, getInboxReceipt, decideApproval, allowInboxItems, answerInboxItem, decideWork, getNotification, listEventLedger, getLedgerEvent, listRoutineRuns,
  listConversationForks, listWorkForks, getFork, cancelFork,
  getInboxReply, recoverInboxReply: Object.assign(recoverInboxReply, { authorize: authorizeInboxReply }),
  listConversations, listMessages: call => listMessages(call, requireRunLink), markConversationRead,
  sendMessage: Object.assign(sendMessage, { traceAccess: messageTarget }), sendNow, sendCardAction, stopTurn, streamConversation, uploadFile,
  startConversation: Object.assign(startConversation, { traceAccess: startTarget }), listTemplates, listSkills, listRoutines, updateRoutine,
  getDeliverable, downloadDeliverable, getAttachment, downloadAttachment, issueDesktopTicket, desktopClipboard: Object.assign(useDesktopClipboard, { authorize: authorizeDesktopClipboard }),

  getMeta: ({ deps }) => {
    const which = deps.installation?.();
    return {
      api: API_VERSION,
      server: deps.version,
      build: { version: deps.version, commit: deps.buildCommit || "unknown" },
      installation: { mode: deps.installationMode(), ...(which !== undefined ? { id: which.id, name: which.name } : {}) },
      capabilities: OPERATIONS.filter(operation => operation.tier === "stable").map(operation => operation.operationId),
      preview: OPERATIONS.filter(operation => (operation.tier as string) === "preview").map(operation => operation.operationId),
    };
  },

  getMe: meOf,
};
