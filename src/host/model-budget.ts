import { MIN_COMPACT_AT_TOKENS } from "../config-custom-models.ts";

/** Built-in limits are scoped to an exact preset and model. Custom slots own theirs already. */
export interface ModelBudget {
  provider: string;
  model: string;
  contextWindow?: number;
  compactAtTokens?: number;
  maxTokens?: number;
}

export const budgetKeys = ["contextWindow", "compactAtTokens", "maxTokens"] as const;
export function validBudget(key: typeof budgetKeys[number], n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= (key === "compactAtTokens" ? MIN_COMPACT_AT_TOKENS : 1);
}

export function savedBudgets(raw: unknown): ModelBudget[] {
  if (!Array.isArray(raw)) return [];
  const rows: ModelBudget[] = [];
  for (const item of raw) {
    if (typeof item?.provider !== "string" || typeof item.model !== "string") continue;
    const row: ModelBudget = { provider: item.provider, model: item.model };
    for (const k of budgetKeys) if (validBudget(k, item[k])) row[k] = item[k];
    if (budgetKeys.some(k => row[k] !== undefined)) rows.push(row);
  }
  return rows;
}
