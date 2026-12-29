import type { SpendRow, BudgetMode } from "./spend-limits.ts";

export interface BudgetRule { tokens: number; mode: BudgetMode }
export type BudgetChange = { scope: string; rule: BudgetRule | null };
type Target = { id:string; name:string };

export function validRule(value: unknown): value is BudgetRule {
  const v = value as BudgetRule;
  return !!v && Number.isSafeInteger(v.tokens) && v.tokens > 0 && (v.mode === "alert" || v.mode === "stop");
}

// Current directory membership determines which departmental pools a person's day counts towards.
// Unattributed background work counts only against the organisation, never an inferred employee.
export class OrganisationBudgets {
  readonly rules = new Map<string,BudgetRule>();
  private total = 0;
  private readonly people = new Map<string,number>();
  directory?: {
    enabled: () => boolean;
    people: () => Target[];
    departments: () => {key:string;name:string;channelId?:string;vendorId?:string;retained?:boolean}[];
    membership: (id:string) => {eligible?:boolean; departmentKeys:readonly string[]};
  };

  reset() { this.total = 0; this.people.clear(); }

  count(row: SpendRow) {
    const tokens = row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    this.total += tokens;
    if (row.principal) this.people.set(row.principal,(this.people.get(row.principal) ?? 0) + tokens);
  }

  apply({scope,rule}: BudgetChange) {
    if (rule === null) this.rules.delete(scope);
    else if (validRule(rule)) this.rules.set(scope,rule);
  }

  targets() {
    const targets = new Map([["org",""]]);
    for (const d of this.directory?.departments() ?? []) targets.set("department:"+d.key,[d.name,d.channelId,d.vendorId].filter(Boolean).join(" · "));
    for (const p of this.directory?.people() ?? []) targets.set("person:"+p.id,p.name);
    return targets;
  }

  totals(includeDepartments: boolean) {
    const totals = new Map([["org",this.total]]);
    for (const [person,tokens] of this.people) {
      totals.set("person:"+person,tokens);
      if (includeDepartments) for (const key of new Set(this.directory?.membership(person).departmentKeys ?? [])) {
        const scope = "department:"+key;
        totals.set(scope,(totals.get(scope) ?? 0)+tokens);
      }
    }
    return totals;
  }

  view() {
    const totals = this.totals(true), targets = this.targets();
    for (const key of this.rules.keys()) if (!targets.has(key)) targets.set(key,key);
    // From the list before a sync that did not succeed: nobody is matched to a department until one does, so its use reads 0 (INV-3885).
    const retained = new Set((this.directory?.departments() ?? []).filter(d => d.retained).map(d => "department:"+d.key));
    return Array.from(targets,([scope,name]) => ({scope,name,used:totals.get(scope) ?? 0,rule:this.rules.get(scope) ?? null,...(retained.has(scope) ? {retained:true} : {})}));
  }

  check(person: string | undefined, notify: (scope:string, level:number, used:number, rule:BudgetRule) => void, unavailable = false) {
    const scopes = ["org"];
    if (person) {
      scopes.push("person:"+person);
      const departments = [...this.rules].filter(([scope]) => scope.startsWith("department:"));
      if (departments.length) {
        const membership = this.directory?.membership(person);
        if ((!membership || membership.eligible === false) && departments.some(([,rule]) => rule.mode === "stop")) return true;
        for (const key of new Set(membership?.departmentKeys)) scopes.push("department:"+key);
      }
    }
    const totals = this.totals(scopes.length > 2);
    let stop = false;
    for (const scope of scopes) {
      const rule = this.rules.get(scope);
      if (!rule) continue;
      const used = totals.get(scope) ?? 0;
      if (used >= rule.tokens * 0.8) notify(scope,used >= rule.tokens ? 100 : 80,used,rule);
      if ((unavailable || used >= rule.tokens) && rule.mode === "stop") stop = true;
    }
    return stop;
  }
}
