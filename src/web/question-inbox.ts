import type { WatchedQuestion } from "../host/question-expiry.ts";
import { questionOf } from "./transcript.ts";

export type QuestionAnswerRefusal = "question-not-waiting" | "question-not-for-you";

type QuestionPerson = { id: string; identities: readonly string[] };

function principalIdFor(identity: string, people: readonly QuestionPerson[]): string {
  return people.find(person => person.id === identity || person.identities.includes(identity))?.id ?? identity;
}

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

/** Reject a stale or misaddressed answer before it becomes a person-message turn. */
export function questionAnswerOf(
  questions: readonly WatchedQuestion[],
  people: readonly QuestionPerson[],
  input: { agentId: string; conversation: string; questionId: string; userId?: string; operatorId?: string },
  now = Date.now()
): QuestionAnswerRefusal | undefined {
  const question = questions.find(item => item.id === input.questionId && item.agentId === input.agentId && item.conversation === input.conversation);
  if (!question || question.expiresAt <= now) return "question-not-waiting";
  const recipient = question.asker ?? question.forPerson;
  if (recipient === undefined) return undefined;
  const owner = principalIdFor(recipient, people);
  const caller = input.userId ?? input.operatorId;
  return caller !== undefined && principalIdFor(caller, people) === owner ? undefined : "question-not-for-you";
}
