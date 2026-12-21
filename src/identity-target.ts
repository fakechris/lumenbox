/** Resolve only among authorized candidates. An ID always wins. A label must identify exactly one candidate.
 * For stored IDs use an ID-only lookup, never a label fallback. */
export function namedTarget<T extends { id: string; name?: string }>(rows: readonly T[], value: unknown): T | undefined {
  if (typeof value !== "string" || !value.trim()) return;
  const direct = rows.find(row => row.id === value);
  if (direct) return direct;
  const matches = rows.filter(row => row.name === value);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Deleted and inaccessible agent IDs must never be interpreted as new display names. */
export const isAgentId = (key: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key);

type Agent = { id: string; profile: { name: string } };
export function agentTargetByName<T extends Agent>(rows: readonly T[], value: unknown): T | undefined {
  if (typeof value !== "string" || !value.trim()) return;
  const key = value.trim();
  const direct = rows.find(row => row.id === key);
  if (direct || isAgentId(key)) return direct;
  const matches = rows.filter(row => row.profile.name.toLowerCase() === key.toLowerCase());
  return matches.length === 1 ? matches[0] : undefined;
}

/** Roster presentation order can change at any time. Keep earlier residents ahead of new arrivals. */
export function earliestAgent<T extends { id: string; profile: { createdAt?: string; displayIndex?: number } }>(rows: readonly T[]): T | undefined {
  return rows.reduce<T | undefined>((first, row) => {
    if (!first) return row;
    const date = (row.profile.createdAt ?? "").localeCompare(first.profile.createdAt ?? "");
    return (date || (row.profile.displayIndex ?? 0) - (first.profile.displayIndex ?? 0) || row.id.localeCompare(first.id)) < 0 ? row : first;
  }, undefined);
}
