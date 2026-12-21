/** Resolve legacy operator names once. Never consult a caller's mutable display name to allow an action. */
import { isAgentId } from "../identity-target.ts";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Rule } from "./rules.ts";

type Identity = {id: string; name: string};
export type RuleDirectory = () => { agents: readonly Identity[]; principals: readonly Identity[] };

function bind(dir: string, rule: string, kind: "agents" | "principals", value: string, directory: RuleDirectory): string {
  // Pin exact ids as well as labels, so a deleted id cannot later be inherited as a name.
  const key = createHash("sha256").update(JSON.stringify([rule, kind, value])).digest("hex");
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const path = join(dir, `${key}.json`);
  try {
    const {id} = JSON.parse(readFileSync(path, "utf8"));
    if (typeof id !== "string" || !id) throw new Error("unresolved");
    return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const subjects = directory()[kind];
  const exact = subjects.some(s => s.id === value);
  const matches = kind === "agents" && isAgentId(value) ? [] : subjects.filter(s => s.name.toLowerCase() === value.toLowerCase());
  // Persist ambiguity as well: removing one namesake must not silently authorize the other.
  const id = exact ? value : matches.length === 1 ? matches[0]!.id : null;
  writeFileSync(path, JSON.stringify({id}), {flag: "wx", mode: 0o600});
  if (!id) throw new Error("unresolved");
  return id;
}

export function bindRule(rule: Rule, dir: string, directory?: RuleDirectory): Rule {
  if (rule.effect !== "allow" || !directory) return rule;
  let roster: ReturnType<RuleDirectory> | undefined;
  const lookup = () => roster ??= directory();
  const ids = (kind: "agents" | "principals") => (rule[kind] ?? []).map(value => bind(dir, rule.id, kind, value, lookup));
  return {...rule, agents: ids("agents"), principals: ids("principals")};
}
