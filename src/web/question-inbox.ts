import type { Principals } from "../host/principals.ts";
import type { QuestionWatch, WatchedQuestion } from "../host/question-expiry.ts";
import { questionOf } from "./transcript.ts";
import type { SendMessageDeps } from "./send-message.ts";

export type QuestionAnswerRefusal = "question-not-waiting" | "question-not-for-you";

type QuestionPerson = { id: string; identities: readonly string[] };

/** Who holds a sign-in now, by roster id: asked for a chat account a door put a question to, and for a caller whose door did not say (INV-3420). */
const holderOf = (signIn: string, people: readonly QuestionPerson[]): string => people.find(person => person.identities.includes(signIn))?.id ?? signIn;

/** Map a pending watch to the call that opened it; old watches fall back to its text and creation time. */
export function questionCallIds(entries: readonly unknown[], questions: readonly WatchedQuestion[]): Map<string, string> {
  const calls: { key: string; question: string; at?: number }[] = [];
  for (const raw of entries) {
    const entry = (raw ?? {}) as Record<string, unknown>;
    if (entry.kind !== "blocks" || typeof entry.turnId !== "string" || !Array.isArray(entry.blocks)) continue;
    for (const rawBlock of entry.blocks) {
      const block = rawBlock as Record<string, unknown>;
      if (block.type !== "tool_use" || block.name !== "AskUser" || typeof block.id !== "string") continue;
      const question = questionOf(block.input)?.question;
      if (!question) continue;
      const at = typeof entry.at === "string" ? Date.parse(entry.at) : Number.NaN;
      calls.push({ key: `${entry.turnId}\u0000${block.id}`, question, ...(Number.isFinite(at) ? { at } : {}) });
    }
  }

  const mapped = new Map<string, string>(), used = new Set<string>();
  for (const question of questions) {
    if (question.turnId && question.toolUseId) {
      const key = `${question.turnId}\u0000${question.toolUseId}`;
      if (calls.some(call => call.key === key)) { mapped.set(key, question.id); used.add(key); }
      continue;
    }
    const matches = calls.filter(call => !used.has(call.key) && call.question === question.question);
    const ranked = matches.map(call => ({ call, distance: call.at === undefined ? Number.POSITIVE_INFINITY : Math.abs(call.at - question.askedAt) }))
      .sort((a, b) => a.distance - b.distance);
    const best = ranked[0];
    if (!best || best.distance > 300_000 || (ranked[1] && ranked[1]!.distance === best.distance)) continue;
    if (best.distance === Number.POSITIVE_INFINITY && matches.length !== 1) continue;
    mapped.set(best.call.key, question.id);
    used.add(best.call.key);
  }
  return mapped;
}

export function questionIdForCall(entries: readonly unknown[], questions: Pick<QuestionWatch, "list" | "closedIn">, agentId: string, conversation: string) {
  const open = questions.list().filter(question => question.agentId === agentId && question.conversation === conversation);
  const closed = questions.closedIn(agentId, conversation), done = new Set(closed.map(question => question.id));
  const ids = questionCallIds(entries, [...open, ...closed]);
  return (turn: string, call: string) => {
    const id = ids.get(`${turn}\u0000${call}`);
    return id && done.has(id) ? { id, closed: true as const } : id;
  };
}

export function questionCallContext(input: Pick<Parameters<QuestionWatch["ask"]>[0], "options" | "turnId" | "toolUseId">) {
  return {
    ...(input.options !== undefined ? { options: input.options } : {}),
    ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
    ...(input.toolUseId !== undefined ? { toolUseId: input.toolUseId } : {}),
  };
}

/** Reject a stale or misaddressed answer before it becomes a person-message turn. */
export function questionAnswerOf(
  questions: readonly WatchedQuestion[],
  people: readonly QuestionPerson[],
  input: { agentId: string; conversation: string; questionId: string; userId?: string; personId?: string; operatorId?: string },
  now = Date.now()
): QuestionAnswerRefusal | undefined {
  const question = questions.find(item => item.id === input.questionId && item.agentId === input.agentId && item.conversation === input.conversation);
  if (!question || question.expiresAt <= now) return "question-not-waiting";
  // Put to a chat account: whoever holds it now. Put to the person whose turn asked: the roster id the question kept.
  const owner = question.asker !== undefined ? holderOf(question.asker, people) : question.forPerson;
  if (owner === undefined) return undefined;
  const caller = input.personId ?? (input.userId !== undefined ? holderOf(input.userId, people) : input.operatorId);
  return caller === owner ? undefined : "question-not-for-you";
}

export function questionSendCallbacks(
  questions: Pick<QuestionWatch, "list" | "noteReply" | "noteSaid">,
  principals: Pick<Principals, "list" | "byId">,
  operatorId: () => string | undefined,
  publish: (event: Parameters<SendMessageDeps["admitted"]>[0]) => void
): Pick<SendMessageDeps, "questionAnswer" | "admitted"> {
  return {
    questionAnswer: input => questionAnswerOf(questions.list(), principals.list(), { ...input, operatorId: operatorId() }),
    admitted: event => {
      if (event.questionId !== undefined) {
        const question = questions.list().find(item => item.id === event.questionId && item.agentId === event.agentId && item.conversation === event.conversation);
        if (question) questions.noteReply(event.agentId, question.asker ?? question.forPerson, event.questionId, event.conversation);
      } else questions.noteSaid(event.agentId, event.conversation, event.personId ?? event.userId, id => principals.byId(id)?.id ?? id, operatorId());
      publish(event);
    },
  };
}
