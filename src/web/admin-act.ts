/**
 * How an Admin route writes its act before it takes effect (docs/111 §7, INV-2313): one call that
 * writes the lines and, when they could not be written, is the refusal the route answers with —
 * `503 admin-ledger-failed`, nothing done. The ledger itself is src/host/admin-ledger.ts.
 */
import { recorded, type AdminAct, type WriteAdminAct } from "../host/admin-ledger.ts";
import { apiError } from "./api-error.ts";

export type Refusal = { status: number; body: unknown };

/** Writes every act; the refusal when they could not be written, undefined when they were. */
export function unrecorded(write: WriteAdminAct, ...acts: AdminAct[]): Refusal | undefined {
  return recorded(write, ...acts) ? undefined : { status: 503, body: apiError("admin-ledger-failed") };
}

/**
 * A credential's line in `tokens.jsonl`, written before the credential exists: the refusal when it could not be
 * (docs/111 §7). Same answer as an administration line, because it is the same promise.
 */
export function unrecordedMint(write: () => void): Refusal | undefined {
  try { write(); return undefined; }
  catch { return { status: 503, body: apiError("admin-ledger-failed") }; }
}

/** A quota save's acts: the default, each person's, each department's, as numbers (null: back to the default). */
export function quotaActs(personalBoxQuota: unknown, people: Record<string, number | null>, departments: Record<string, number | null>): AdminAct[] {
  const shown = (value: unknown) => (value === null ? "default" : String(value));
  return [
    ...(personalBoxQuota !== undefined ? [{ act: "quota.default", after: shown(personalBoxQuota) }] : []),
    ...Object.entries(people).map(([person, value]) => ({ act: "quota.person", person, after: shown(value) })),
    ...Object.entries(departments).map(([subject, value]) => ({ act: "quota.department", subject, after: shown(value) })),
  ];
}

/** A scopes save's acts: one per scope added, changed or removed, by name. What a scope grants is in scopes.json; its secrets by id, never by value. */
export function scopeActs(before: readonly { id: string; name: string }[], after: readonly { id: string; name: string }[]): AdminAct[] {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  return [
    ...after.filter(next => !before.some(was => was.id !== "" && was.id === next.id && same(was, next))).map(next => ({ act: "policy.scope-save", subject: next.name })),
    ...before.filter(was => !after.some(next => next.id === was.id)).map(was => ({ act: "policy.scope-remove", subject: was.name })),
  ];
}

/** What a model settings save changes, by name: the settings it names and the variables it writes, never their values. */
export function configChangeNames(body: Record<string, unknown>, env: Record<string, unknown>): string {
  const settings = ["provider", "model", "baseUrl", "customModelSlot", "deleteCustomModelSlot", "modelDefaults", "allowWorkers", "boxImage", "hostExec", "startupItem", "boxRegion", "boxTimezone"].filter(key => body[key] !== undefined);
  return [...settings, ...Object.keys(env)].join(", ");
}
