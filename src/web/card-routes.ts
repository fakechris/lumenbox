/**
 * The cards a page shows in a conversation, read in one answer (INV-2853): the consents waiting at the gate, the
 * secrets and settings agents asked for, and the desktops handed over — each as its own route lists it
 * (`GET /api/policy` `pending`, `GET /api/secrets/requests`, `GET /api/handover`), each filtered for the reader by the
 * rule that route uses, and all three with the stream position they are true at. The three lists and the position are
 * read in one synchronous step, so a page that holds cards by id can tell which of two answers is the later and which
 * endings an answer already contains (page-store.ts `storeInstallCards`).
 */
interface OfAgent { agentId: string }

export interface CardSources<A extends OfAgent, S extends OfAgent, H> {
  position: string;
  approvals: readonly A[]; secrets: readonly S[]; handovers: readonly H[];
  /** In an organisation, who may see a wait is decided for the wait itself; elsewhere by its agent. A handover always by the wait. */
  wait: ((row: A | S | H) => boolean) | undefined;
  seesWait: (row: H) => boolean;
  seesAgent: (agentId: string) => boolean;
  mayReadAgent: (agentId: string) => boolean;
}

export function cardsNow<A extends OfAgent, S extends OfAgent, H>({ position, approvals, secrets, handovers, wait, seesWait, seesAgent, mayReadAgent }: CardSources<A, S, H>) {
  return { position, approvals: approvals.filter(wait ?? (row => seesAgent(row.agentId))), secrets: secrets.filter(wait ?? (row => mayReadAgent(row.agentId))), handovers: handovers.filter(seesWait) };
}

/** `GET /api/handover` (the desktops handed over, alone) and `GET /api/cards`; false when `route` is neither. */
export function cardsRoute<A extends OfAgent, S extends OfAgent, H>(route: string, send: (body: unknown) => void, sources: CardSources<A, S, H>): boolean {
  if (route === "GET /api/handover") send({ pending: sources.handovers.filter(sources.seesWait) });
  else if (route === "GET /api/cards") send(cardsNow(sources));
  else return false;
  return true;
}
