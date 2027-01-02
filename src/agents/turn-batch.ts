/**
 * How much one turn takes from the queue (INV-1572).
 *
 * Selection decides *which* messages belong together — one conversation, one lane, one
 * principal, a kickoff alone. It did not decide how many: a lane of background notices was taken
 * whole, so on 2026-11-04 the 1,366 job-end notices queued across a restart would all have gone
 * into one turn — a context no model reads well, if it fits at all. Now a turn takes at most
 * AGENTBOX_TURN_BATCH_ITEMS messages (8) and AGENTBOX_TURN_BATCH_KB of their text (24); the rest
 * stays queued in order and the follow-up turn the bus already wakes for what is left takes the
 * next ones. A single message larger than the byte limit still forms a batch of its own rather
 * than being split: grouping is a matter of how much is read at once, never of who said it.
 */

import { canShareTurn, type InboundMessage } from "./admitted-message.ts";
import { sameRequest, type WorkAttention } from "./work-attention.ts";
import { chooseLane, laneOf, SYSTEM_SENDER } from "./lanes.ts";
import { envNumber } from "../config.ts";

export interface BatchLimits {
  items: number;
  bytes: number;
}

export function batchLimitsFrom(read: (name: string, fallback: number) => number = envNumber): BatchLimits {
  return { items: Math.max(1, Math.floor(read("AGENTBOX_TURN_BATCH_ITEMS", 8))), bytes: Math.max(1, Math.floor(read("AGENTBOX_TURN_BATCH_KB", 24) * 1024)) };
}

/** The longest prefix of `messages` within the limits; never empty when `messages` is not. */
export function boundBatch<T extends { text: string }>(messages: readonly T[], limits: BatchLimits): T[] {
  const taken: T[] = [];
  let bytes = 0;
  for (const message of messages) {
    const size = Buffer.byteLength(message.text, "utf8");
    if (taken.length > 0 && (taken.length >= limits.items || bytes + size > limits.bytes)) break;
    taken.push(message);
    bytes += size;
  }
  return taken;
}

// A returned delegation and a host failure receipt can arrive on different lanes.
// Only their owner can read them together. Keep each admission intact for custody,
// cancellation, transcript attribution and recovery. Never combine tool scopes.
function returned(m: InboundMessage, owner: string, focus: WorkAttention): boolean {
  const { work, settles, execution } = m;
  if (!work || work.owner !== owner || !focus.valid(work, owner) || work.conversation !== (m.conversation ?? "main") ||
      !settles?.delegations.length || settles.request !== work.id || m.steerable === false || m.childScope || m.toolScope ||
      m.taskBinding || m.forkReceipt || m.solo || m.audit || m.resumeOf || m.goal || m.noticeOf || m.lane ||
      execution?.kind !== "derived" || execution.id !== work.id) return false;
  const host = m.fromId === SYSTEM_SENDER;
  if (host ? execution.source !== "work" || settles.why === "returned" : execution.source !== "peer" || !m.relayed || settles.why !== "returned") return false;
  const current = focus.byId(work.id);
  return !!current && sameRequest(current, work) && settles.delegations.every(id => current.delegations?.some(d =>
    d.id === id && d.from === owner && (host || d.to === m.fromId) && d.settled?.ref === m.id && d.settled.why === settles.why));
}

/** Select a candidate batch without changing the request or consuming any admission. */
export function selectBatch(mine: readonly InboundMessage[], now: number, limits: BatchLimits, owner?: string, focus?: WorkAttention): InboundMessage[] {
  // One lane per turn — so a person's question is never batched into the same turn
  // as a nightly digest, and never queues behind one either.
  const chosen = chooseLane(mine, now);
  if (chosen === undefined) return [];

  const inLane = mine.filter(message => laneOf(message) === chosen);
  const first = inLane[0];
  if (chosen !== "user" && first && owner && focus && returned(first, owner, focus)) {
    const results: InboundMessage[] = [];
    for (const m of mine) {
      if (m.personId !== first.personId || !canShareTurn(m, first) || !m.work || !sameRequest(m.work, first.work!) || !returned(m, owner, focus)) {
        if (laneOf(m) === chosen) break;
        continue;
      }
      results.push(m);
    }
    if (results.length > 1) {
      const bounded = boundBatch(results, limits);
      if (bounded.includes(first)) return bounded;
    }
  }
  // A kickoff — a message flagged steerable:false — is one piece of work with its own
  // card and board row, and it gets a turn of its own: the first one alone when it is
  // at the head, and otherwise everything ahead of it. Chat messages still batch (R1a):
  // two lines typed in quick succession are one thought, and a turn per line would
  // answer each with half the context. Before this, three links queued behind a
  // running turn were drained into one turn together, and the three cards that
  // promised three answers all showed the same one.
  // Different principals must never share the authority of a batched turn.
  const otherPrincipal = inLane.findIndex((message, i) => i > 0 && !canShareTurn(message, inLane[0]));
  const sameAuthority = inLane.findIndex(message => message.work?.id !== inLane[0]?.work?.id || message.work?.generation !== inLane[0]?.work?.generation || message.fromId !== inLane[0]?.fromId && chosen === "agent");
  const boundary = Math.min(otherPrincipal < 0 ? inLane.length : otherPrincipal, sameAuthority < 0 ? inLane.length : sameAuthority);
  const samePrincipal = inLane.slice(0, boundary);
  const firstKickoff = samePrincipal.findIndex(message => message.steerable === false);
  return boundBatch( // and at most so many, so much: the rest is the next turn's (INV-1572)
    firstKickoff === 0 ? samePrincipal.slice(0, 1) : firstKickoff > 0 ? samePrincipal.slice(0, firstKickoff) : samePrincipal, limits);
}
