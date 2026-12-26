import type { AgentBus } from "../agents/bus.ts";
import { PERSON_STOP, SEND_NOW } from "../agents/step-interrupt.ts";
import type { PolicyGate } from "./policy.ts";

/**
 * A person's Stop, from any door (INV-2421): the page, a chat's /stop, the phone. What is next is refused (the
 * policy flag, cleared when the next turn starts) and what runs now ends now: the bus aborts the turn's signal, so
 * the model stream is cut and a wait gives up, instead of the turn running on to its next step — which was up to a
 * minute in which the button seemed to do nothing.
 */
export function stopAgent(policy: PolicyGate, bus: AgentBus, agentId: string, by = "user", sendNow?: { conversation: string; messageId: string; principalId: string | undefined; personId?: string | undefined }): boolean {
  if (sendNow) return bus.sendNow(agentId, sendNow.conversation, sendNow.messageId, sendNow.principalId, sendNow.personId);
  // Read before the interrupt. What is being stopped is the work this agent has for a person: the turns it runs for them, and
  // every request of its own that still stands, whatever state it is in — a fork still running under it, a report already
  // queued and not yet read, a colleague's answer on its way. What arrives for such a request after the stop is kept and
  // starts nothing until the person speaks there (INV-3598); one rule, not one per kind of thing that can arrive. A scheduled
  // run also ends now, and its conversation does not wait: nobody speaks there, so the next run would never start.
  // What the person had already sent and the agent had not read is before the stop, however close: told apart by the order
  // the inbox admitted it in, never by the clock (INV-3601).
  policy.stop(agentId, by, [...bus.personTurnsOf(agentId, true), ...(bus.workAttention?.standingIn(agentId) ?? [])], bus.admittedThrough);
  bus.interruptAgents([agentId], "stopped", "person");
  return true;
}

/**
 * A wait a person's Stop ends at once (INV-2421).
 *
 * Pressing Stop aborts the turn's signal, but a tool awaited in full held the turn until it returned: a shell
 * command up to its foreground window, a wait on a job up to its timeout — a minute of nothing on the page. This
 * resolves `undefined` the moment the signal aborts *because a person stopped the agent*; any other abort (a
 * priority message, a box going away) keeps the old behaviour of waiting for the result. The work itself is not
 * cancelled here: the caller decides what becomes of it.
 */
export function unlessStopped<T>(work: Promise<T>, signal: AbortSignal | undefined, stopped: () => boolean): Promise<T | undefined> {
  if (signal === undefined) return work;
  const interrupted = () => signal.reason === PERSON_STOP || signal.reason === SEND_NOW || stopped();
  if (signal.aborted && interrupted()) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = () => { if (interrupted()) resolve(undefined); };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

function reason(signal?: AbortSignal): string {
  return signal?.reason === SEND_NOW ? "a person chose Send now" : "a person pressed Stop";
}

export const interruptedCommand = (signal?: AbortSignal) =>
  `Not finished: ${reason(signal)} while this command ran. It is being ended; its output was not kept.`;

export const interruptedWait = (jobId: string, signal?: AbortSignal) =>
  `Stopped waiting: ${reason(signal)}. ${jobId} keeps running.`;
