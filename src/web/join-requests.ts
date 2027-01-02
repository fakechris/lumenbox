/**
 * What an Admin needs to decide a request to join, and what the Admin who comes second is told (docs/109 §2).
 *
 * Both are the server's, from the ledger, the directory and the roster as they are at that moment; a page draws them.
 * - **the facts** (`requestFacts`): department and title where the directory lists the person, whether it does at all,
 *   what became of them here before (refused, removed, left), and what each role would give them now.
 * - **the answer already given** (`decidedAlready`): two Admins can have the same request open. The first answer stands
 *   and the second is refused with who decided, what, and when. It never reads as their own press having worked.
 *   A held directory sync is answered the same way (`heldAlready`).
 */
import { join } from "node:path";
import { ADMINISTRATION_LEDGER } from "../host/admin-ledger.ts";
import { type Activations, type JoinRequest, REASON_MAX } from "../host/activations.ts";
import type { DirectoryPerson, DirectorySnapshot, DirectorySource } from "../host/directory.ts";
import { ledgerLines } from "../host/ledger-store.ts";
import type { Principals } from "../host/principals.ts";
import type { OnboardingDeps } from "./activation-progress.ts";
import { type ApiError, apiError } from "./api-error.ts";

export interface Removal { at: string; by?: string }

/** When an Admin last took this person off the roster, read from the administration ledger; nobody is asked for often enough to keep an index. */
export function lastRemoval(home: string, principalId: string, since: string): Removal | undefined {
  let found: Removal | undefined;
  for (const line of ledgerLines(join(home, ADMINISTRATION_LEDGER))) {
    if (!line.includes('"people.remove"')) continue;
    try {
      const act = JSON.parse(line) as { at?: string; act?: string; person?: string; by?: string };
      if (act.act === "people.remove" && act.person === principalId && act.at !== undefined && act.at >= since) found = { at: act.at, ...(act.by !== undefined ? { by: act.by } : {}) };
    } catch { /* not a record */ }
  }
  return found;
}

/**
 * What approving as a Member gives somebody: their own sandbox now, at first use, one they may make themselves (also
 * where the one made for them is gone: a second is not made), the one
 * they still have, or none for now: because the directory does not list them, or because their limit allows none.
 */
export type SandboxGiven = "now" | "first-use" | "self" | "kept" | "unlisted" | "none";

export interface RequestFactsDeps {
  activations: Activations;
  principals: Pick<Principals, "byId" | "isKnown" | "resolve">;
  boxesHeld: (principalId: string) => number;
  onboarding?: OnboardingDeps;
  /** Whether there is a sandbox everybody here shares. */
  teamSandbox?: () => boolean;
  removal?: (principalId: string, since: string) => Removal | undefined;
}

/**
 * The Admin a ledger line names, by their roster id. Undefined where no person has that id: the installation's own token,
 * or a sign-in, which lines written before 0.5.34 kept. An Admin the directory brought in has that same sign-in as their
 * roster id, so an old line of theirs still names them; a sign-in is never looked up as one here (INV-3420).
 */
const adminNamed = (principals: Pick<Principals, "byId">, by: string | undefined): { by?: string } => {
  const name = by === undefined ? undefined : principals.byId(by)?.name;
  return name === undefined ? {} : { by: name };
};

/** The departments the directory has somebody in, by name. */
export const departmentNames = (snapshot: DirectorySnapshot | undefined, row: DirectoryPerson | undefined): string[] =>
  (row?.departmentVendorIds ?? []).flatMap(id => snapshot?.departments.find(each => each.vendorId === id)?.name || []);

const MADE = { activation: "now", "first-use": "first-use", never: "self" } as const;

export function requestFacts(source: DirectorySource, request: JoinRequest, snapshot: DirectorySnapshot | undefined, deps: RequestFactsDeps) {
  const { activations, principals } = deps, identity = `${source.channelId}:${request.subject}`;
  const row = snapshot?.people.find(person => person.vendorSubject === request.subject);
  const departments = departmentNames(snapshot, row);
  const before = activations.activation(source, request.subject), refused = activations.refusals(source, request.subject);
  const person = before?.principalId ?? identity;
  const removed = before === undefined || before.leftAt !== undefined ? undefined : deps.removal?.(person, before.at);
  const named = <T extends { by?: string }>({ by, ...said }: T) => ({ ...said, ...adminNamed(principals, by) });
  const quota = deps.onboarding?.quotaOf(identity);
  const sandbox: SandboxGiven | undefined = deps.boxesHeld(person) > 0 ? "kept" : deps.onboarding === undefined ? undefined
    : quota !== undefined && quota < 1 ? (snapshot !== undefined && row === undefined ? "unlisted" : "none")
      : deps.onboarding.autoBoxes.madeBefore(person) ? "self" : MADE[deps.onboarding.autoBoxes.madeAt()];
  const same = (other: string | undefined, subject: string) => subject !== request.subject && other !== undefined && other === request.name;
  return {
    ...request, listed: row !== undefined,
    /** Somebody else of this channel has the same name, asking too or listed: the page then shows which account this is. */
    ...(activations.requests(source).some(each => same(each.name, each.subject)) || snapshot?.people.some(each => same(each.name, each.vendorSubject)) ? { namesake: true } : {}),
    /** False while this channel's directory has not been read: then nobody can be said to be missing from it. */
    directory: snapshot !== undefined,
    ...(departments.length > 0 ? { departments } : {}), ...(row?.title !== undefined ? { title: row.title } : {}),
    earlier: {
      ...(refused !== undefined ? { refused: named(refused) } : {}),
      // Let in before, and not here any more: taken off by an Admin, or no longer listed at a sync.
      ...(before?.leftAt !== undefined ? { left: { at: before.leftAt } } : before !== undefined ? { removed: named(removed ?? {}) } : {}),
    },
    gives: { ...(sandbox !== undefined ? { sandbox } : {}), team: deps.teamSandbox?.() === true },
  };
}

/** A refusal's reason as it is kept: one line, or the answer that it is too long. Undefined when none was given. */
export function reasonOf(value: unknown): { reason?: string } | { refused: ApiError } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "string") return { refused: apiError("join-reason-long", { n: REASON_MAX }) };
  const reason = value.replace(/\s+/g, " ").trim();
  return reason.length > REASON_MAX ? { refused: apiError("join-reason-long", { n: REASON_MAX }) } : reason === "" ? {} : { reason };
}

/** The refusal of a second answer: who decided, what and when, or that the request changed. `reread`: what the page shows is no longer so. */
export type AnsweredAlready = { status: 409; body: ApiError & { reread: true; decided?: { outcome: "approved" | "refused" | "kept" | "ended"; at: string; by: string; role?: string; reason?: string; count?: number } } };

export function decidedAlready(source: DirectorySource, subject: string, state: string, deps: { activations: Activations; principals: Pick<Principals, "byId" | "isKnown" | "resolve"> }): AnsweredAlready {
  const { activations, principals } = deps, identity = `${source.channelId}:${subject}`;
  const answer = (error: ApiError, decided?: AnsweredAlready["body"]["decided"]): AnsweredAlready => ({ status: 409, body: { ...error, reread: true, ...(decided !== undefined ? { decided } : {}) } });
  if (state === "asked") return answer(apiError("join-asked-again"));
  const last = activations.decided(source, subject), by = adminNamed(principals, last?.by).by ?? "Admin";
  if (state === "active") {
    const name = principals.isKnown(identity) ? principals.resolve(identity).name : activations.activation(source, subject)?.name ?? "";
    return last?.outcome === "approved" && last.role !== undefined ? answer(apiError(`join-approved-${last.role}`, { by, name }), { ...last, by }) : answer(apiError("join-already-in", { name }));
  }
  if (last?.outcome !== "refused") return answer(apiError("org-role-conflict"));
  return answer(last.reason !== undefined ? apiError("join-refused-why", { by, reason: last.reason }) : apiError("join-refused", { by }), { ...last, by });
}

/** A held sync somebody else answered, or that a later sync replaced; `waiting`: another one is held now. */
export function heldAlready(source: DirectorySource, waiting: boolean, deps: { activations: Activations; principals: Pick<Principals, "byId"> }): AnsweredAlready {
  const last = deps.activations.heldDecided(source), by = adminNamed(deps.principals, last?.by).by ?? "Admin";
  const answer = (error: ApiError, decided = false): AnsweredAlready => ({ status: 409, body: { ...error, reread: true, ...(decided && last !== undefined ? { decided: { ...last, by } } : {}) } });
  if (waiting || last === undefined || last.by === "sync") return answer(apiError("held-changed"));
  return answer(last.outcome === "ended" ? apiError("held-ended", { by, n: last.count }) : apiError("held-kept", { by }), true);
}
