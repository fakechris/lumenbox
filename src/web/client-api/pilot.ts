import { DeviceSignIns } from "../device-sign-in.ts";
import type { DeviceHolder, DeviceStore } from "../device-credentials.ts";
import { IdempotencyStore } from "../idempotency.ts";
import { clientApi, refuse, type ClientApiDeps } from "./frame.ts";
import { HANDLERS, metaOf } from "./handlers.ts";
import { OPERATIONS, type OperationId } from "./schema.ts";

// New client operations need an explicit public exposure decision.
const published = new Set<OperationId>([
  "getMeta", "listAuthProviders", "startOAuth", "exchangeOAuthCode", "refreshDeviceToken", "signOutDevice",
  "getMe", "listAgents", "getAgent", "listBoxes", "listWork", "getWork", "listWorkHistory",
  "getBoard", "getChanges", "streamEvents", "listInbox", "listInboxReceipts", "getInboxReceipt", "getInboxReply", "recoverInboxReply",
  "decideApproval", "allowInboxItems", "answerInboxItem", "decideWork", "getNotification", "listEventLedger", "getLedgerEvent", "listRoutineRuns",
  "listConversationForks", "listWorkForks", "getFork", "cancelFork", "listConversations", "listMessages", "markConversationRead",
  "startSidechat", "sendMessage", "sendNow", "sendCardAction", "stopTurn", "streamConversation", "uploadFile", "exportMessages",
  "startConversation", "listTemplates", "listSkills", "listRoutines", "updateRoutine", "getDeliverable", "downloadDeliverable", "getAttachment", "downloadAttachment",
  "setDevicePush", "clearDevicePush", "getPushDiagnostics", "testDevicePush",
]);
export const pilotOperations = OPERATIONS.filter(op => published.has(op.operationId))
  .map(op => op.operationId === "startOAuth" ? { ...op, secret: true as const } : op);

export interface PilotBinding {
  channel: string;
  origin: string;
  audience: string;
  active(): boolean;
}

export function pilotApi(deps: ClientApiDeps, devices: DeviceStore, binding: PilotBinding) {
  const { channel, origin, audience, active } = binding;
  // Private sign-ins, even through this same channel, do not prove strict employee admission.
  const pending = new DeviceSignIns();
  const holds = (holder: DeviceHolder) => holder.pilotAudience === audience && active() && deps.devices.holds(holder);
  const api = clientApi({
    ...deps,
    secretIdempotency: new IdempotencyStore({ ttlMs: 30_000 }),
    tokens: { ...deps.tokens, clientFor: token => devices.clientFor(token, holds) },
    files: { ...deps.files, live: id => devices.live(id, holds) },
    devices: {
      ...deps.devices,
      providers: locale => deps.devices.providers(locale).filter(p => p.id === channel && p.type === "dingtalk"),
      start(input) {
        if (!active() || input.providerId !== channel) return undefined;
        if (!input.state) return refuse("api-param-invalid", { name: "state", why: "required" });
        if (!["lumenbox://oauth/callback", "lumenbox://login/complete"].includes(input.redirectUri)
            && !deps.devices.appRedirects.has(input.redirectUri)) return refuse("auth-redirect-invalid");
        const started = pending.start(input);
        return { authorizationUrl: origin + "/auth/" + channel + "?device=" + started.id, expiresAt: started.expiresAt };
      },
      exchange: (code, verifier, check) => active() ? pending.exchange(code, verifier, check) : undefined,
      signIn: input => devices.signIn({ ...input, pilotAudience: audience }),
      refresh: token => devices.refresh(token, holds),
      waits: undefined, // a pilot's phone signs in again once it is let in
    },
  }, { operations: pilotOperations, handlers: { ...HANDLERS, getMeta: call => metaOf(call, pilotOperations) } });
  return { ...api, pending, holds };
}
