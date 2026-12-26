import { isPersonalBoxQuota, type AgentboxConfig } from "../config.ts";
import type { ErrorCode } from "../i18n/server-errors.ts";

type Changes = Record<string, number | null>;
type Result = { error: ErrorCode } | { patch: Changes; departmentPatch: Changes };

/** Settings can submit a batch. The console edits one value and includes its original
 * value so a stale tab cannot overwrite a newer decision. */
export function quotaPatch(body: Record<string, unknown>, people: { id: string }[], departments: { key: string }[], config: AgentboxConfig): Result {
  const valid = (value: unknown) => value === null || isPersonalBoxQuota(value);
  const previous: (number | null)[] = [];
  if (body.personalBoxQuota !== undefined) {
    if (!valid(body.personalBoxQuota)) return { error: "quota-range" };
    previous.push(config.personalBoxQuota ?? null);
  }
  const overrides = body.personBoxQuotas;
  if (overrides !== undefined && (overrides === null || typeof overrides !== "object" || Array.isArray(overrides))) return { error: "person-quotas-shape" };
  const patch: Changes = Object.create(null);
  const ids = new Set(people.map(person => person.id));
  for (const [id, value] of Object.entries(overrides ?? {})) {
    if (!ids.has(id) || !valid(value)) return { error: "person-quota-entry" };
    patch[id] = value;
    previous.push(Object.hasOwn(config.personBoxQuotas ?? {}, id) ? config.personBoxQuotas![id]! : null);
  }
  const departmentPatch: Changes = Object.create(null);
  const byDepartment = body.departmentBoxQuotas;
  if (byDepartment !== undefined && (!byDepartment || typeof byDepartment !== "object" || Array.isArray(byDepartment))) return { error: "department-quotas-shape" };
  const known = new Set(departments.map(item => item.key));
  for (const [key, value] of Object.entries(byDepartment ?? {})) {
    const existing = Object.hasOwn(config.departmentBoxQuotas ?? {}, key);
    if (!valid(value) || (!known.has(key) && !(value === null && existing))) return { error: "department-quota-entry" };
    departmentPatch[key] = value;
    previous.push(existing ? config.departmentBoxQuotas![key]! : null);
  }
  if (body.previousQuota !== undefined && (previous.length !== 1 || previous[0] !== body.previousQuota)) return { error: "quota-conflict" };
  return { patch, departmentPatch };
}
