/**
 * A person's message to an agent, from the page (`POST /api/prompt`) or a phone (`POST /api/v1/conversations/{id}/messages`,
 * INV-2214): one path, so what a turn receives, what the chat it belongs to is told and what the record says are the same
 * whichever screen it came from. The caller has already said who is asking and that they may drive this agent's box (the
 * page's `refused`, the client API's reach); this is everything after that.
 *
 * A message to a conversation that belongs to an outside chat is repeated in that chat, marked as coming from the console,
 * and the agent's reply follows it there: context two readers see differently is the failure everything else avoids.
 */

import { isSidechat } from "./sidechat.ts";
import { randomUUID } from "node:crypto";
import { personRoot } from "../agents/principal-root.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import { isContextCommand } from "../host/context-recovery.ts";
import { isGoalCommand } from "../host/goal-mode.ts";
import { isForkChild } from "../host/pending-work.ts";
import { receiveSend, type SendReceipt } from "../host/send-trace.ts";
import type { Tracer } from "../host/trace.ts";
import type { PromptOptions } from "../host/prompt-options.ts";
import { isRetryCommand } from "../host/retry-recovery.ts";
import { isRecoveryCommand } from "../host/task-recovery.ts";
import { isContinuationRefusal, type NotStarted } from "../agents/turn-outcome.ts";
import type { ErrorCode } from "../i18n/server-errors.ts";

export interface SendMessageDeps {
  sideSource?(agentId: string, conversation: string): boolean;
  has(agentId: string): boolean;
  modelReady(agentId: string, pick?: unknown): Promise<boolean | "model-choice-gone">;
  /** A card press continues the work its card was drawn for (surface-action.ts), or is refused with why. */
  surfaceWork(input: { action: unknown; text: string; agentId: string; conversation: string }): { work?: WorkStamp; taskBinding: { taskId: string; role: "executor" } } | { error: string } | undefined;
  /** The outside chat a conversation belongs to, when it belongs to one. */
  chatKeyFor(conversation: string): string | undefined;
  pushToChat(chatKey: string, text: string, about: string): void;
  /**
   * The orchestrator's turn for a person's message (`Orchestrator.submit`). Resolves with the not-started outcome when
   * the message was refused at admission: the refusal's code is read from that value, never from an error's class (INV-2850).
   */
  turn(agentId: string, text: string, caller: { userId?: string; personId?: string }, options: PromptOptions): Promise<NotStarted | undefined>;
  transcriptLength(agentId: string, conversation: string): number;
  replySince(agentId: string, from: number, conversation: string): string;
  /** This member's conversation has no turn in flight and nothing ready to start one (`Orchestrator.settleIn`): what a chat's reply waits for. */
  settleIn(agentId: string, conversation: string): Promise<void>;
  /** Told once the message is in the agent's queue: the page's `prompt` event. */
  admitted(event: { agentId: string; messageId: string; text: string; conversation: string; userId?: string; personId?: string; questionId?: string; at?: string }): void;
  /** An inbox answer names the pending question so stale or another person's item cannot be answered. */
  questionAnswer?(input: { agentId: string; conversation: string; questionId: string; userId?: string; personId?: string }): "question-not-waiting" | "question-not-for-you" | undefined;
  failed(agentId: string, message: string): void;
  log(line: string): void;
}

export interface SendMessage {
  sendReceipt?: SendReceipt;
  chatModel?: unknown;
  orgReader?: import("../host/org-reads.ts").MemberStamp;
  agentId: string;
  text: string;
  conversation?: string;
  /** Who is asking: absent for the installation's own credential. */
  userId?: string;
  /** Their roster id, from a door that already holds it (an app's sign-in names the person, not an account); absent, the turn's door finds who holds `userId`. */
  personId?: string;
  messageId: string;
  /** A press on a card the agent drew (show-ui.ts): `{ surface, name }`. */
  surfaceAction?: unknown;
  workRelation?: unknown;
  capture?: boolean;
  /** What the outside chat is told instead of the whole text (comments, INV-3346: a count and where to read them). */
  chatLine?: string;
  /** Host-chosen only, never read from a request: the live task this message continues (comments, INV-3346). */
  taskBinding?: { taskId: string; role: "executor" };
  sendNow?: boolean;
  questionId?: string;
}

export function promptId(body: Record<string, unknown>) {
  return typeof body.messageId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(body.messageId) ? body.messageId : randomUUID();
}

export function consolePrompt(body: Record<string, unknown>, headers: NodeJS.Dict<string | string[]>, tracer?: Tracer) {
  return {
    sendReceipt: receiveSend(tracer, headers),
    chatModel: body.chatModel, conversation: typeof body.conversation === "string" ? body.conversation : undefined,
    ...(body.capture === true ? { capture: true } : {}),
    surfaceAction: body.surfaceAction, workRelation: body.workRelation, sendNow: body.sendNow === true,
    ...(typeof body.questionId === "string" ? { questionId: body.questionId } : {}),
  };
}

export type SendResult =
  | { admitted: true; messageId: string; conversation: string; at?: string }
  | { refused: ErrorCode; status: number; vars?: Record<string, string> }
  /** The queue would not take it (a stopped resource, a work root that cannot be written): nothing was admitted. */
  | { failed: string };

type PromptAdmissionEvent = {
  type: "prompt";
  agentId: string;
  messageId: string;
  text: string;
  userId: string;
  conversation: string;
  at?: string;
};

export function promptAdmission(
  broadcast: (event: PromptAdmissionEvent) => void,
  agentId: string,
  messageId: string,
  text: string,
  userId: string,
  conversation: string,
) {
  return {
    messageId,
    onAdmitted: (at?: string) => {
      broadcast({ type: "prompt", agentId, messageId, text, userId, conversation, at });
    },
  };
}

/** Sends a person's message; resolves once it is in the agent's queue, or with why it is not. The turn runs on after. */
export async function sendMessage(deps: SendMessageDeps, input: SendMessage): Promise<SendResult> {
  const { agentId } = input, text = input.text.trim();
  if (isContextCommand(text) || isRecoveryCommand(text) || isRetryCommand(text) || isGoalCommand(text)) return { refused: "console-context-command", status: 409 };
  if (!deps.has(agentId)) return { refused: "agent-unknown", status: 404, vars: { agent: agentId } };
  if (text === "") return { refused: "text-required", status: 400 };
  const conversation = input.conversation !== undefined && input.conversation !== "" ? input.conversation : MAIN_CONVERSATION;
  if (isForkChild(conversation)) return { refused: "fork-read-only", status: 409 }; // INV-1667
  if (input.questionId !== undefined) {
    const refusal = deps.questionAnswer ? deps.questionAnswer({ agentId, conversation, questionId: input.questionId,
      ...(input.userId !== undefined ? { userId: input.userId } : {}), ...(input.personId !== undefined ? { personId: input.personId } : {}) }) : "question-not-waiting";
    if (refusal) return { refused: refusal, status: refusal === "question-not-for-you" ? 403 : 409 };
  }
  const ready = await deps.modelReady(agentId, input.chatModel);
  if (ready === "model-choice-gone") return { refused: ready, status: 409 };
  if (!ready) return { refused: "model-not-configured", status: 409 };
  if (isSidechat(conversation) && !deps.sideSource?.(agentId, conversation)) return { refused: "sidechat-source", status: 409 };
  const surfaceWork = input.surfaceAction ? deps.surfaceWork({ action: input.surfaceAction, text, agentId, conversation }) : undefined;
  if (surfaceWork !== undefined && "error" in surfaceWork) return { refused: "surface-work-unavailable", status: 409, vars: { reason: surfaceWork.error } };
  const chatKey = conversation === MAIN_CONVERSATION ? undefined : deps.chatKeyFor(conversation);
  // A thread from before the directory existed is addressable again on its next inbound message; said, because a
  // message that quietly goes nowhere is the failure this codebase keeps finding.
  if (conversation !== MAIN_CONVERSATION && chatKey === undefined) deps.log(`console message to ${conversation} stays on the web: no chat recorded for it`);
  const before = deps.transcriptLength(agentId, conversation);
  const work = surfaceWork !== undefined
    ? { ...(surfaceWork.work ? { work: surfaceWork.work, workRelation: "continue" as const } : {}), taskBinding: surfaceWork.taskBinding, steerable: false }
    : input.taskBinding !== undefined ? { taskBinding: input.taskBinding, steerable: false }
    : input.workRelation === "new" || input.workRelation === "continue" ? { workRelation: input.workRelation as "new" | "continue" } : {};
  return new Promise<SendResult>(resolve => {
    let admitted = false;
    const onAdmitted = (at?: string) => {
      admitted = true;
      if (chatKey !== undefined) deps.pushToChat(chatKey, input.chatLine ?? `〔控制台〕${text}`, "console");
      deps.admitted({
        agentId, messageId: input.messageId, text, conversation,
        ...(input.userId !== undefined ? { userId: input.userId } : {}), ...(input.personId !== undefined ? { personId: input.personId } : {}),
        ...(input.questionId !== undefined ? { questionId: input.questionId } : {}),
        ...(at !== undefined ? { at } : {}),
      });
      resolve({ admitted: true, messageId: input.messageId, conversation, ...(at !== undefined ? { at } : {}) });
    };
    const caller = input.userId !== undefined ? { userId: input.userId, ...(input.personId !== undefined ? { personId: input.personId } : {}) } : {};
    void deps.turn(agentId, text, caller, { execution: personRoot(input.userId), conversation, messageId: input.messageId, ...work,
      ...(input.sendReceipt ? { sendReceipt: input.sendReceipt } : {}),
      ...(input.capture ? { solo: true } : {}),
      ...(typeof input.chatModel === "string" ? { chatModel: input.chatModel } : {}),
      ...(input.orgReader ? { orgReader: input.orgReader } : {}), onAdmitted, sendNow: !input.capture && input.sendNow === true })
      .then(async refusal => {
        if (refusal !== undefined) {
          // Only a continuation the work's state refuses is a client's 409; any other reason nothing ran is a failure to queue.
          if (!admitted) resolve(isContinuationRefusal(refusal.code) ? { refused: refusal.code, status: 409 } : { failed: refusal.reason });
          return;
        }
        // The page reads the transcript and waits on nothing. A chat's reply belongs to the same room the interjection went
        // to, read back once this conversation is quiet, as the channel path does: a turn opened here by what arrived
        // meanwhile is part of it, anybody else's work is not (INV-2674). A wait that runs out is not this turn failing.
        if (chatKey === undefined) return;
        try {
          await deps.settleIn(agentId, conversation);
          const said = deps.replySince(agentId, before, conversation);
          if (said !== "") deps.pushToChat(chatKey, said, "console reply");
        } catch (error) { deps.log(`console reply to ${chatKey} not sent: ${error instanceof Error ? error.message : String(error)}`); }
      }, (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        deps.log(`turn failed: ${message}`);
        deps.failed(agentId, message);
        if (!admitted) resolve({ failed: message });
      });
  });
}
