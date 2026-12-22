/**
 * The order of the agent list (INV-1626): what moved last is on top, and an agent waiting on
 * the person is above everything that merely moved. A→Z stays as the person's choice. The list
 * is the first screen, and the person arrives asking what needs them, not who exists.
 *
 * Written once as a plain function and shipped to the page as its own source (`ROW_ORDER_JS`),
 * so the test and the page run the same comparator.
 */

export interface OrderedRow {
  name: string;
  unreadCount?: number;
  facts?: { lastActivityAt?: string; awaiting?: { since: string }; unreadCount?: number; mine?: { at?: string; unread: boolean } };
}

/**
 * Where several people share an agent the server says what moved for the one reading (`facts.mine`, INV-3381), and that alone
 * orders the row: another member's exchange still counts on it, and does not lift it. Else the row's own facts do.
 */
export function rowMoved(row: OrderedRow): { at: string; unread: boolean } {
  const facts = row.facts;
  if (facts && facts.mine) return { at: facts.mine.at || "", unread: facts.mine.unread };
  return { at: (facts && facts.lastActivityAt) || "", unread: (row.unreadCount || (facts && facts.unreadCount) || 0) > 0 };
}

/** Waiting on the person first, then per-person unread, then newest activity, then name. A→Z is the name alone (INV-1626, INV-2796). */
export function rowOrder<T extends OrderedRow>(rows: readonly T[], mode: "recent" | "az"): T[] {
  const byName = (a: OrderedRow, b: OrderedRow): number => a.name.localeCompare(b.name);
  if (mode === "az") return [...rows].sort(byName);
  const moved = (row: OrderedRow): string => rowMoved(row).at;
  const waits = (row: OrderedRow): number => (row.facts && row.facts.awaiting ? 1 : 0);
  const unread = (row: OrderedRow): number => (rowMoved(row).unread ? 1 : 0);
  return [...rows].sort((a, b) => waits(b) - waits(a) || unread(b) - unread(a) || (moved(b) > moved(a) ? 1 : moved(b) < moved(a) ? -1 : 0) || byName(a, b));
}

/** Teams by their most recent member — the comment above the list claimed this for a year; now it is so. */
export function teamOrder<T extends OrderedRow>(groups: Record<string, readonly T[]>, mode: "recent" | "az"): string[] {
  const names = Object.keys(groups);
  if (mode === "az") return names.sort((a, b) => a.localeCompare(b));
  const newest = (team: string): string => rowOrder(groups[team] ?? [], "recent").map(row => (row.facts && row.facts.awaiting ? "~" : "") + rowMoved(row).at)[0] ?? "";
  return names.sort((a, b) => (newest(b) > newest(a) ? 1 : newest(b) < newest(a) ? -1 : 0) || a.localeCompare(b));
}

/** The page's copy: the functions above, verbatim, as a classic script. */
export const ROW_ORDER_JS = `${rowMoved.toString()}\n${rowOrder.toString()}\n${teamOrder.toString()}\n`;
