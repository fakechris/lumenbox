/**
 * The client API's contract, its refusals (docs/106 §7): every error code the OpenAPI document lists for an operation is
 * provoked on that operation on a real server and answers with its status and the `{ code, error, requestId }` body, and an
 * operation that needs a scope refuses a token without it. Its own file: it makes the most requests of the contract's tests.
 * The world is testing/contract-world.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openApiDocument } from "./openapi.ts";
import { ERRORS, OPERATIONS, SCOPE_NAMES, type ApiErrorCode, type Operation } from "./schema.ts";
import { PROVED_ELSEWHERE, server, REDIRECT, WELL_FORMED, PNG, REPLY_ID, UNOWNED_REPLY_ID, assertRefusal, type Doc } from "./testing/contract-world.test.ts";

test("every error the document lists for an operation is provoked on it, and an operation with a scope refuses a token without it", async t => {
  const box = await server(t, { door: true, replies: true });
  const doc = openApiDocument() as Doc;
  const gone = await box.mint({ principalId: "gus", label: "leaver", scopes: SCOPE_NAMES });
  const staying = box.roster.filter(person => person.id !== "gus");
  new box.Principals().save(staying);
  const bogus = `lbxp_${"0".repeat(48)}`;
  const dee = (await box.mint({ principalId: "dee", label: "p", scopes: SCOPE_NAMES })).token;
  const viewer = (await box.mint({ principalId: "vic", label: "v", scopes: SCOPE_NAMES })).token;
  let keyedDevice: Awaited<ReturnType<typeof box.keyedPhone>> | undefined;
  const keyed = async () => (keyedDevice ??= await box.keyedPhone());
  /** Ivy is let in, then removed before her phone finishes signing in: it is told her access is gone. */
  const ivyLeavesBefore = async (finish: () => Promise<Response>) => {
    new box.Principals().save(staying.filter(person => person.id !== "ivy"));
    try { return await finish(); } finally { new box.Principals().save(staying); }
  };
  /** The credential and the address whose request budget `api-rate-limited` spends, once for the file. */
  const busy: { token?: string; from: string } = { from: box.fresh() };
  const bodyOf = (operation: Operation) => (operation.requestBody !== undefined ? { body: WELL_FORMED[operation.operationId] } : {});
  const CONFLICT_FIELD: Record<string, string> = {
    startOAuth: "state", exchangeOAuthCode: "code", checkJoinRequest: "waitToken", describePairingCode: "code", pairDevice: "code", refreshDeviceToken: "refreshToken", decideApproval: "reason", answerInboxItem: "reason", decideWork: "note",
    startSidechat: "text", sendMessage: "text", sendCardAction: "action", issueDesktopTicket: "mode", desktopClipboard: "text", setDevicePush: "connId", cancelFork: "reason",
    startConversation: "agentId", updateRoutine: "enabled", pauseAgent: "reason", allowInboxItems: "items", recoverInboxReply: "recoveryToken",
  };
  const ann = (await box.mint({ principalId: "ann", label: "ann", scopes: SCOPE_NAMES })).token;
  /** The agent hidden from listings, paused by Ann: what a resume is refused on. */
  const paused = async () => { await (await box.call(box.op("pauseAgent"), { token: ann, id: box.ids.hidden, body: {} })).body?.cancel(); };
  const proof = (signature: string) => ({ keyId: "key-1", signature });
  /** The administration ledger cannot be written while `act` runs: a directory stands where its file goes. */
  const ledgerDown = async (act: () => Promise<Response>) => {
    const ledger = join(box.home, "administration.jsonl");
    rmSync(ledger, { force: true });
    mkdirSync(ledger);
    try { return await act(); } finally { rmSync(ledger, { recursive: true, force: true }); }
  };
  const starting = (body: Record<string, unknown>) => ({ ...WELL_FORMED.startConversation, agentId: box.ids.writer, ...body });
  /** Where an operation is made to answer a code its own way: a credential in the body, not in `Authorization`. */
  const special: Record<string, Partial<Record<ApiErrorCode, () => Promise<Response>>>> = {
    getInboxReply: { "api-role-needed": () => box.call(box.op("getInboxReply"), { token: viewer }) },
    recoverInboxReply: {
      "api-not-found": () => box.call(box.op("recoverInboxReply"), { token: ann, id: REPLY_ID,
        body: WELL_FORMED.recoverInboxReply, headers: { "idempotency-key": "wrong-owner-1" } }),
      "api-role-needed": () => box.call(box.op("recoverInboxReply"), { token: viewer,
        body: WELL_FORMED.recoverInboxReply, headers: { "idempotency-key": "viewer-role-1" } }),
      "api-param-invalid": () => box.call(box.op("recoverInboxReply"), { token: dee,
        body: { action: 123 }, headers: { "idempotency-key": "bad-reply-param" } }),
      "reply-recovery-refused": () => box.call(box.op("recoverInboxReply"), { token: dee,
        body: WELL_FORMED.recoverInboxReply, headers: { "idempotency-key": "stale-reply-token" } }),
      "admin-ledger-failed": async () => {
        const { recoveryToken } = await (await box.call(box.op("getInboxReply"), { id: UNOWNED_REPLY_ID, token: ann })).json() as { recoveryToken: string };
        return ledgerDown(() => box.call(box.op("recoverInboxReply"), { id: UNOWNED_REPLY_ID, token: ann,
          body: { action: "discard", recoveryToken }, headers: { "idempotency-key": "admin-reply-1" } }));
      },
    },
    refreshDeviceToken: {
      "api-credential-invalid": () => box.call(box.op("refreshDeviceToken"), { body: WELL_FORMED.refreshDeviceToken }),
      "api-credential-expired": () => box.call(box.op("refreshDeviceToken"), { body: { refreshToken: box.staleRefresh } }),
      "access-removed": async () => {
        const signedIn = await box.phone();
        await (await box.call(box.op("deleteDevice"), { token: dee, id: signedIn.tokens.deviceId })).body?.cancel();
        return box.call(box.op("refreshDeviceToken"), { body: { refreshToken: signedIn.tokens.refreshToken } });
      },
    },
    exchangeOAuthCode: {
      "access-removed": async () => {
        const { code, verifier } = await box.doorCode("union-ivy");
        return ivyLeavesBefore(() => box.call(box.op("exchangeOAuthCode"), { body: { code, codeVerifier: verifier, redirectUri: REDIRECT, deviceName: "Ivy's phone", platform: "ios" } }));
      },
    },
    // Pausing takes an Admin; resuming, an Admin's signed proof. A changed proof under one key is another request.
    pauseAgent: {
      "api-role-needed": () => box.call(box.op("pauseAgent"), { token: dee, body: {} }),
      "admin-ledger-failed": () => ledgerDown(() => box.call(box.op("pauseAgent"), { token: ann, id: box.ids.writer, body: {} })),
    },
    resumeAgent: {
      // Its one field is an object the frame does not look inside: a body that is no object at all.
      "api-param-invalid": () => box.call(box.op("resumeAgent"), { token: ann, body: [] }),
      "admin-ledger-failed": async () => {
        await paused();
        const phone = await box.keyedPhone("ding:ann-staff");
        return ledgerDown(() => box.call(box.op("resumeAgent"), { token: phone.token, id: box.ids.hidden, body: { stepUp: phone.proof(box.ids.hidden, "resume") } }));
      },
      "api-role-needed": () => box.call(box.op("resumeAgent"), { token: dee, body: {} }),
      "step-up-required": async () => { await paused(); return box.call(box.op("resumeAgent"), { token: ann, id: box.ids.hidden, body: {} }); },
      "step-up-invalid": async () => {
        await paused();
        return box.call(box.op("resumeAgent"), { token: (await box.keyedPhone("ding:ann-staff")).token, id: box.ids.hidden, body: { stepUp: proof(randomBytes(64).toString("base64url")) } });
      },
      "api-idempotency-conflict": async () => {
        const headers = { "idempotency-key": `key-${randomBytes(6).toString("hex")}` };
        await (await box.call(box.op("resumeAgent"), { token: dee, body: { stepUp: proof("aaaa") }, headers })).body?.cancel();
        return box.call(box.op("resumeAgent"), { token: dee, body: { stepUp: proof("bbbb") }, headers });
      },
    },
    allowInboxItems: {
      "api-role-needed": () => box.call(box.op("allowInboxItems"), { token: viewer, body: WELL_FORMED.allowInboxItems }),
      "api-idempotency-conflict": async () => {
        const headers = { "idempotency-key": `key-${randomBytes(6).toString("hex")}` }, item = { id: "approval:no-such", fingerprint: "fp-no-such" };
        await (await box.call(box.op("allowInboxItems"), { token: dee, body: { items: [item] }, headers })).body?.cancel();
        return box.call(box.op("allowInboxItems"), { token: dee, body: { items: [{ ...item, fingerprint: "fp-other" }] }, headers });
      },
    },
    decideApproval: {
      "api-role-needed": async () => box.call(box.op("decideApproval"), { token: viewer, id: "ap-self", body: { decision: "allow", scope: "once" } }),
      "approval-always-refused": () => box.call(box.op("decideApproval"), { token: dee, id: "ap-self", body: { decision: "allow", scope: "always" } }),
      "step-up-required": () => box.call(box.op("decideApproval"), { token: dee, id: "ap-reach", body: { decision: "allow", scope: "once" } }),
      "step-up-invalid": async () => box.call(box.op("decideApproval"), { token: (await keyed()).token, id: "ap-reach", body: { decision: "allow", scope: "once", stepUp: { keyId: "key-1", signature: randomBytes(64).toString("base64url") } } }),
      "inbox-answer-invalid": () => box.call(box.op("decideApproval"), { token: dee, id: "ap-self", body: { decision: "allow", scope: "forever" } }),
    },
    answerInboxItem: {
      "api-not-found": () => box.call(box.op("answerInboxItem"), { token: dee, id: "outbox:no-such-draft", body: { action: "reject", reason: "no" } }),
      "api-role-needed": () => box.call(box.op("answerInboxItem"), { token: viewer, id: "outbox:dr-1", body: { action: "reject", reason: "no" } }),
      "step-up-required": () => box.call(box.op("answerInboxItem"), { token: dee, id: "outbox:dr-1", body: { action: "approve" } }),
      "step-up-invalid": async () => box.call(box.op("answerInboxItem"), { token: (await keyed()).token, id: "outbox:dr-1", body: { action: "approve", stepUp: { keyId: "key-1", signature: randomBytes(70).toString("base64url") } } }),
      "inbox-answer-invalid": () => box.call(box.op("answerInboxItem"), { token: dee, id: "outbox:dr-1", body: { action: "answer", text: "hello" } }),
    },
    decideWork: {
      "api-role-needed": () => box.call(box.op("decideWork"), { token: viewer, id: box.ids.t2, body: { decision: "done" } }),
      "decision-refused": () => box.call(box.op("decideWork"), { token: dee, id: box.ids.t2, body: { decision: "keep-open" } }),
      "inbox-answer-invalid": () => box.call(box.op("decideWork"), { token: dee, id: box.ids.t2, body: { decision: "put-off" } }),
    },
    exportMessages: {
      "api-param-invalid": () => box.call(box.op("exportMessages"), { token: dee, body: { messageIds: false } }),
      "api-role-needed": () => box.call(box.op("exportMessages"), { token: dee, body: WELL_FORMED.exportMessages }),
      "api-not-found": async () => box.call(box.op("exportMessages"), { token: (await box.phone()).tokens.accessToken, body: WELL_FORMED.exportMessages }),
    },
    startSidechat: {
      "api-role-needed": () => box.call(box.op("startSidechat"), { token: viewer, body: WELL_FORMED.startSidechat }),
      "console-context-command": () => box.call(box.op("startSidechat"), { token: dee, body: { ...WELL_FORMED.startSidechat, clientMessageId: "side-new-0001", text: "/new" } }),
    },
    sendMessage: {
      "api-role-needed": () => box.call(box.op("sendMessage"), { token: viewer, body: WELL_FORMED.sendMessage }),
      "console-context-command": () => box.call(box.op("sendMessage"), { token: dee, body: { clientMessageId: "contract-new-0001", text: "/new" } }),
      "upload-unknown": () => box.call(box.op("sendMessage"), { token: dee, body: { ...WELL_FORMED.sendMessage, clientMessageId: "contract-file-0001", attachmentIds: ["up_nope"] } }),
    },
    sendCardAction: { "api-role-needed": () => box.call(box.op("sendCardAction"), { token: viewer, body: WELL_FORMED.sendCardAction }) },
    sendNow: {
      "api-role-needed": () => box.call(box.op("sendNow"), { token: viewer }),
      "api-idempotency-conflict": async () => {
        const operation = box.op("sendNow"), headers = { "idempotency-key": "send-now-key-0001" };
        await (await box.call(operation, { token: dee, messageId: "first", headers })).body?.cancel();
        return box.call(operation, { token: dee, messageId: "second", headers });
      },
    },
    stopTurn: { "api-role-needed": () => box.call(box.op("stopTurn"), { token: viewer }) },
    streamConversation: { "api-param-invalid": () => box.call(box.op("streamConversation"), { token: dee, id: "x".repeat(401) }) },
    uploadFile: {
      "api-not-found": () => box.upload(dee, PNG, "image/png", { query: "?conversationId=no-such-thing&name=a.png" }),
      "api-param-invalid": () => box.upload(dee, PNG, "image/png", { query: "?name=a.png" }),
      "api-role-needed": () => box.upload(viewer, PNG, "image/png"),
      "upload-too-large": () => box.upload(dee, Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]), "image/png"),
      "upload-type-refused": () => box.upload(dee, Buffer.from("<svg/>"), "image/svg+xml"),
      "api-idempotency-key-invalid": () => box.upload(dee, PNG, "image/png", { headers: { "idempotency-key": "short" } }),
      "fork-read-only": () => box.upload(dee, PNG, "image/png", { query: `?conversationId=${encodeURIComponent(box.forks.conversation)}&name=a.png` }),
      "api-idempotency-conflict": async () => {
        await (await box.upload(dee, PNG, "image/png", { headers: { "idempotency-key": "upload-key-0001" } })).body?.cancel();
        return box.upload(dee, Buffer.concat([PNG, Buffer.from("x")]), "image/png", { headers: { "idempotency-key": "upload-key-0001" } });
      },
    },
    getDeliverable: { "api-param-invalid": () => box.call(box.op("getDeliverable"), { token: dee, id: "x".repeat(401) }) },
    listConversationForks: { "api-param-invalid": () => box.call(box.op("listConversationForks"), { token: dee, id: "x".repeat(401) }) },
    cancelFork: {
      "api-role-needed": () => box.call(box.op("cancelFork"), { token: viewer, id: box.forks.loose, body: WELL_FORMED.cancelFork }),
      // Running on the record, with no turn and no sandbox job the host could stop and see stopped: refused, never said stopped.
      "fork-cancel-failed": () => box.call(box.op("cancelFork"), { token: dee, id: box.forks.loose, body: WELL_FORMED.cancelFork }),
    },
    downloadDeliverable: {
      "api-not-found": () => box.call(box.op("downloadDeliverable"), { query: "?link=not-a-link" }),
      "api-param-invalid": () => box.call(box.op("downloadDeliverable")),
      // The credential that asked for the link is revoked: the link ends with it.
      "link-expired": async () => {
        const holder = await box.mint({ principalId: "dee", label: "brief", scopes: SCOPE_NAMES });
        const { url } = await (await box.call(box.op("getDeliverable"), { token: holder.token })).json() as { url: string };
        await (await fetch(`${box.base}/api/client-tokens/revoke`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: holder.credential.id }) })).body?.cancel();
        return fetch(`${box.base}${url}`);
      },
    },
    getAttachment: { "api-param-invalid": () => box.call(box.op("getAttachment"), { token: dee, id: "x".repeat(1201) }) },
    downloadAttachment: {
      "api-not-found": () => box.call(box.op("downloadAttachment"), { query: "?link=not-a-link" }),
      "api-param-invalid": () => box.call(box.op("downloadAttachment")),
      // The credential that asked for the link is revoked: the link ends with it.
      "link-expired": async () => {
        const holder = await box.mint({ principalId: "dee", label: "brief", scopes: SCOPE_NAMES });
        const { url } = await (await box.call(box.op("getAttachment"), { token: holder.token })).json() as { url: string };
        await (await fetch(`${box.base}/api/client-tokens/revoke`, { method: "POST", headers: box.operator, body: JSON.stringify({ id: holder.credential.id }) })).body?.cancel();
        return fetch(`${box.base}${url}`);
      },
    },
    issueDesktopTicket: {
      "desktop-control-refused": () => box.call(box.op("issueDesktopTicket"), { token: dee, body: { mode: "control" } }),
      // Pat's own sandbox is attached with no address: nothing to watch there now.
      "desktop-unavailable": async () => box.call(box.op("issueDesktopTicket"), { token: (await box.mint({ principalId: "pat", label: "p", scopes: SCOPE_NAMES })).token, id: box.ids.patBot, body: { mode: "view" } }),
    },
    desktopClipboard: {
      "desktop-clipboard-refused": () => box.call(box.op("desktopClipboard"), { token: viewer, body: {} }),
      "desktop-unavailable": async () => box.call(box.op("desktopClipboard"), { token: (await box.mint({ principalId: "pat", label: "p", scopes: SCOPE_NAMES })).token, id: box.ids.patBot, body: {} }),
      "desktop-clipboard-failed": async () => {
        box.sandbox.clipboard.fail = true;
        try { return await box.call(box.op("desktopClipboard"), { token: dee, body: {} }); }
        finally { box.sandbox.clipboard.fail = false; }
      },
    },
    getNotification: {
      "api-not-found": () => box.call(box.op("getNotification"), { token: dee, id: "999999999" }),
      "api-param-invalid": () => box.call(box.op("getNotification"), { token: dee, id: "zero" }),
      "api-param-unknown": () => box.call(box.op("getNotification"), { token: dee, id: "1", query: "?nope=1" }),
    },
    // Only a device is woken: a personal token is refused, before its body is looked at.
    setDevicePush: { "device-credential-needed": () => box.call(box.op("setDevicePush"), { token: dee, body: WELL_FORMED.setDevicePush }) },
    clearDevicePush: { "device-credential-needed": () => box.call(box.op("clearDevicePush"), { token: dee }) },
    // Diagnostics and a test wake are a device's own: a personal token has no device to speak of.
    getPushDiagnostics: { "device-credential-needed": () => box.call(box.op("getPushDiagnostics"), { token: dee }) },
    testDevicePush: { "device-credential-needed": () => box.call(box.op("testDevicePush"), { token: dee }) },
    startConversation: {
      "api-role-needed": () => box.call(box.op("startConversation"), { token: viewer, body: starting({}) }),
      "console-context-command": () => box.call(box.op("startConversation"), { token: dee, body: starting({ clientMessageId: "contract-start-new1", text: "/new" }) }),
      "upload-unknown": () => box.call(box.op("startConversation"), { token: dee, body: starting({ clientMessageId: "contract-start-file", attachmentIds: ["up_nope"] }) }),
    },
    listSkills: { "api-not-found": () => box.call(box.op("listSkills"), { token: dee, query: "?agentId=no-such-agent" }) },
    updateRoutine: {
      "api-role-needed": () => box.call(box.op("updateRoutine"), { token: viewer, body: { enabled: false } }),
      // Turned on with a placeholder nobody filled in: it stays off.
      "skill-placeholders": () => box.call(box.op("updateRoutine"), { token: dee, id: "unfilled", body: { enabled: true } }),
    },
    pairDevice: {
      "access-removed": async () => {
        const { code } = await box.pairingCode("ding:ivy-staff");
        return ivyLeavesBefore(() => box.call(box.op("pairDevice"), { body: { code, deviceName: "Ivy's phone", platform: "ios" } }));
      },
    },
  };

  const provoke: Record<ApiErrorCode, ((operation: Operation) => Promise<Response>) | undefined> = {
    "api-credential-needed": operation => box.call(operation),
    "api-credential-invalid": operation => box.call(operation, { token: bogus }),
    "api-credential-expired": operation => box.call(operation, { token: box.expired }),
    "access-removed": operation => box.call(operation, { token: gone.token }),
    "sign-in-limited": async operation => {
      const from = box.fresh();
      for (let tries = 0; tries < 20; tries += 1) {
        // A credential in the body is tried in the body; any other, as a bearer.
        const answer = await box.call(operation, operation.signIn === true ? { from, body: WELL_FORMED[operation.operationId] } : { token: bogus, from });
        if (answer.status === 429) return answer;
        await answer.body?.cancel();
      }
      throw new Error("never limited");
    },
    "api-scope-needed": async operation => {
      const without = await box.mint({ principalId: "dee", label: "narrow", scopes: SCOPE_NAMES.filter(scope => scope !== operation.scope) });
      return box.call(operation, { token: without.token });
    },
    "api-param-unknown": async operation => box.call(operation, { query: "?nope=1", ...(operation.auth === "none" ? {} : { token: (await box.mint({ principalId: "dee", label: "p", scopes: SCOPE_NAMES })).token }) }),
    // The limiter counts a credential's requests, or an address's without one, across every operation (frame.ts `limited`):
    // the budget is spent once on the cheapest read, then each operation is asked once over it. Spending it again on every
    // operation ran ~18,000 real requests through their handlers and took the file past its 30 seconds on CI (INV-2344).
    "api-rate-limited": async operation => {
      const anonymous = operation.auth === "none";
      if (!anonymous && busy.token === undefined) busy.token = (await box.mint({ principalId: "dee", label: "busy", scopes: SCOPE_NAMES })).token;
      const over = { from: busy.from, ...(anonymous ? {} : { token: busy.token }) };
      // What waiting phones repeat has its own count, which only it spends.
      const cheapest = operation.repeats === true ? operation : box.op(anonymous ? "getMeta" : "getMe");
      // Not spent yet, or its window ended in between: spend it, and ask this operation again.
      for (let round = 0; round < 3; round += 1) {
        const answer = await box.call(operation, over);
        if (answer.status === 429) return answer;
        await answer.body?.cancel();
        for (let sent = 0; sent < 700; sent += 50) {
          const answers = await Promise.all(Array.from({ length: 50 }, () => box.call(cheapest, over)));
          for (const spent of answers) await spent.body?.cancel();
          if (answers.some(spent => spent.status === 429)) break;
        }
      }
      throw new Error(`${operation.operationId} never limited`);
    },
    "api-param-invalid": async operation => {
      const token = (await box.mint({ principalId: "dee", label: "p", scopes: SCOPE_NAMES })).token;
      // A body's string field given as a number.
      if (operation.requestBody !== undefined) return box.call(operation, { token, body: { ...WELL_FORMED[operation.operationId], [CONFLICT_FIELD[operation.operationId]!]: 12345 } });
      // A POST that takes no body still reads one: a JSON array is not one.
      if (operation.method === "POST") return box.call(operation, { token, body: [] });
      return (operation.query ?? []).some(param => param.name === "limit") ? box.call(operation, { token, query: "?limit=0" }) : box.call(operation, { token, id: "x".repeat(201) });
    },
    "api-not-found": async operation => box.call(operation, { token: (await box.mint({ principalId: "dee", label: "p", scopes: SCOPE_NAMES })).token, id: "no-such-thing", ...bodyOf(operation) }),
    "api-cursor-invalid": async operation => box.call(operation, { token: (await box.mint({ principalId: "dee", label: "p", scopes: SCOPE_NAMES })).token, query: "?cursor=bm90LW91cnM" }),
    "api-operation-unknown": undefined,
    "api-method-not-allowed": undefined,
    "api-idempotency-key-invalid": operation => box.call(operation, { token: dee, ...bodyOf(operation), headers: { "idempotency-key": "short" } }),
    "api-idempotency-conflict": async operation => {
      const key = `key-${randomBytes(6).toString("hex")}`, body = WELL_FORMED[operation.operationId]!, field = CONFLICT_FIELD[operation.operationId]!;
      await (await box.call(operation, { token: dee, body, headers: { "idempotency-key": key } })).body?.cancel();
      return box.call(operation, { token: dee, body: { ...body, [field]: `${String(body[field])}x` }, headers: { "idempotency-key": key } });
    },
    "api-internal": undefined,
    "auth-provider-unknown": () => box.call(box.op("startOAuth"), { body: { ...WELL_FORMED.startOAuth, provider: "nope" } }),
    "auth-redirect-invalid": () => box.call(box.op("startOAuth"), { body: { ...WELL_FORMED.startOAuth, redirectUri: "https://evil.example/callback" } }),
    "auth-code-invalid": () => box.call(box.op("exchangeOAuthCode"), { body: WELL_FORMED.exchangeOAuthCode }),
    "join-declined": undefined,
    "join-wait-over": () => box.call(box.op("checkJoinRequest"), { body: WELL_FORMED.checkJoinRequest }),
    "pairing-code-invalid": () => box.call(box.op("pairDevice"), { body: WELL_FORMED.pairDevice }),
    "refresh-superseded": async () => {
      const { refreshToken } = (await box.phone()).tokens;
      await (await box.call(box.op("refreshDeviceToken"), { body: { refreshToken } })).body?.cancel();
      return box.call(box.op("refreshDeviceToken"), { body: { refreshToken } });
    },
    "device-credential-needed": () => box.call(box.op("signOutDevice"), { token: dee }),
    // Each answered on the operation it belongs to (`special`, above).
    "api-role-needed": undefined, "approval-always-refused": undefined, "step-up-required": undefined, "step-up-invalid": undefined, "inbox-answer-invalid": undefined, "decision-refused": undefined,
    "link-expired": undefined, "desktop-control-refused": undefined, "desktop-unavailable": undefined, "deliverable-missing": undefined, "attachment-missing": undefined,
    "desktop-clipboard-refused": undefined, "desktop-clipboard-failed": undefined, "skill-placeholders": undefined,
    "console-context-command": undefined, "upload-unknown": undefined, "upload-too-large": undefined, "upload-type-refused": undefined, "model-not-configured": undefined, "box-not-running": undefined,
    "fork-cancel-failed": undefined, "admin-ledger-failed": undefined, "reply-recovery-refused": undefined,
    "work-continue-paused": undefined, "work-continue-withdrawn": undefined, "goal-resume-stopped": undefined,
    // A background run's own conversation: read as its parent's is, written in by nobody but the turn that sent it out.
    "fork-read-only": operation => box.call(operation, { token: dee, id: box.forks.conversation, ...bodyOf(operation) }),
    // No card is drawn under this name: the press does nothing and makes no work.
    "surface-work-unavailable": () => box.call(box.op("sendCardAction"), { token: dee, body: WELL_FORMED.sendCardAction }),
  };

  for (const operation of OPERATIONS as readonly Operation[]) {
    const documented = Object.entries(doc.paths[`/api/v1${operation.path}`]![operation.method.toLowerCase()]!.responses).flatMap(([, response]) => response["x-error-codes"] ?? []);
    if (operation.scope !== undefined) assert.ok(documented.includes("api-scope-needed"), `${operation.operationId} documents its scope refusal`);
    for (const code of documented) {
      if (PROVED_ELSEWHERE[code] !== undefined) continue;
      const own = special[operation.operationId]?.[code], how = provoke[code];
      assert.ok(own !== undefined || how !== undefined, `${operation.operationId} documents ${code}: say here how a real server is made to answer it`);
      const answer = own !== undefined ? await own() : await how!(operation);
      await assertRefusal(answer, code, `${operation.operationId} → ${code}`);
      if (ERRORS[code].status === 429) assert.match(answer.headers.get("retry-after") ?? "", /^\d+$/, `${code} says how long to wait`);
    }
  }

  // Outside every operation: an unknown path and a method a path does not take, refused before any credential is read.
  await assertRefusal(await fetch(`${box.base}/api/v1/nothing-here`, { headers: { authorization: `Bearer ${bogus}` } }), "api-operation-unknown", "an unknown path");
  await assertRefusal(await fetch(`${box.base}/api/v1`), "api-operation-unknown", "the bare prefix");
  const wrongMethod = await fetch(`${box.base}/api/v1/me`, { method: "DELETE" });
  await assertRefusal(wrongMethod, "api-method-not-allowed", "DELETE on a GET path");
  assert.equal(wrongMethod.headers.get("allow"), "GET");

  // The page's own credentials are not this API's: the installation token and a cookie are refused here.
  await assertRefusal(await fetch(`${box.base}/api/v1/me`, { headers: { authorization: "Bearer t0k" } }), "api-credential-invalid", "the installation token");
  // A token that did not work is a try, on the record with no token in it.
  const signIns = readFileSync(join(box.home, "sign-ins.jsonl"), "utf8");
  assert.match(signIns, /"door":"client-api","outcome":"failed".*"reason":"unknown-token"/);
  assert.ok(!signIns.includes(bogus));
});
