/**
 * Operator rules: what the people who run this place have decided in advance about what
 * an agent may do without asking (INV-427, docs/50 I1; Claude Tag's auto-mode allow rules).
 *
 * Today's approvals are answers: a person is asked, says yes once, for the session, or
 * always, and the grant is bound to the exact action shown. That is right for the
 * unforeseen and wrong for the routine — a team that lets bots write Jira comments does
 * not want to click "allow" per comment, and a team that never lets a bot delete a
 * branch does not want to rely on the model's judgement each time. Rules are the third
 * thing: written once by an administrator, applied before any model, audited by id.
 *
 * One Markdown file per rule under ~/.agentbox/rules: frontmatter carries the matchers and the
 * effect, the body is what the reviewer reads as a standing instruction. The keys, their
 * spellings and what each matches are defined once, in rules-grammar.ts (INV-1660), which this
 * file parses with and docs/manual/reference-rules.md is generated from.
 *
 * `principal:` is how a person pre-authorises their own routine work (INV-156): the rule
 * applies only while a turn is running for them, from whichever door they drove it —
 * their standing intent travels with them instead of being re-asked per channel. A turn
 * nobody is attributed to (a schedule, a webhook, a restart) matches no such rule, which
 * is the fail-closed direction: an allowance given by a person is not inherited by the
 * machine acting on its own.
 *
 * What an `allow` may and may not do is the whole design: it lifts the operator's *own*
 * configured approval lists and tells the reviewer the operator's standing intent. It
 * never lifts what is not the operator's to lift — a host command always asks (docs/08),
 * and the box's irreversible-action finding (INV-401) always asks. `deny` refuses before
 * anyone is consulted; `ask` forces an approval and names the rule on the card.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { agentboxHome } from "../config.ts";
import { bindRule, type RuleDirectory } from "./rule-subjects.ts";
import { fieldValue, isRuleEffect, RULE_EFFECTS, RULE_FIELDS, ruleField, type RuleEffect, type RuleFieldTarget } from "./rules-grammar.ts";
import { DOCKER_HOME } from "./box-paths.ts";
import { plainWords } from "./command-prefix.ts";
import { isHostCommand, namesTool } from "./local-tool-names.ts";

export type { RuleEffect } from "./rules-grammar.ts";

export interface Rule {
  id: string;
  name: string;
  effect: RuleEffect;
  /** Tool names, or ["*"]. Empty means the rule has no structured matcher. */
  tools: string[];
  /** Complete literal commands for allow, text prefixes for ask and deny. */
  commands: string[];
  /** Hosts, exact or `*.example.com`, for tools whose input carries a URL. */
  hosts: string[];
  /** Directories, for tools whose input carries a path (INV-1700). Absent on rules written before it. */
  paths?: string[];
  /**
   * Whose work this rule is about, by principal id or name (INV-156).
   *
   * Empty means anyone's — the ordinary case, and what every rule written before this
   * meant. Named, the rule applies **only** when the turn is running for one of these
   * people, and a turn nobody is attributed to never matches: a standing allowance that
   * a scheduled run or an unattributed harness turn could pick up would be the opposite
   * of "this person pre-authorised it".
   */
  principals: string[];
  /**
   * Which agents' calls this rule is about, by id or name (INV-1664). Absent or empty means every
   * agent's. Named, a call by any other agent — or by nobody in particular — never matches.
   */
  agents?: string[];
  /**
   * `"agent"` when the rule is an agent's own setting from its Configure dialog
   * (tool-permissions.ts), made per call; absent for a file an operator wrote. The gate decides
   * both on one path, and the verdict says which spoke.
   */
  source?: "agent";
  /** The standing instruction, as the reviewer reads it. */
  text: string;
}

export function rulesDir(): string {
  return process.env.AGENTBOX_RULES ?? join(agentboxHome(), "rules");
}

const list = (value: string | undefined): string[] =>
  value === undefined ? [] : value.split(",").map(entry => entry.trim()).filter(entry => entry !== "");

/** One rule file, or undefined with a reason when it cannot be one. */
export function parseRuleFile(id: string, content: string): { rule?: Rule; problem?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content.replace(/^﻿/, ""));
  if (match === null) return { problem: "no frontmatter (--- name/effect ---)" };
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const at = line.indexOf(":");
    if (at <= 0) continue;
    meta[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).replace(/\s+#.*$/, "").trim();
  }
  const effect = (fieldValue(meta, ruleField("effect")) ?? "").toLowerCase();
  if (!isRuleEffect(effect)) return { problem: `effect must be ${RULE_EFFECTS.slice(0, -1).join(", ")} or ${RULE_EFFECTS.at(-1)} (got ${JSON.stringify(fieldValue(meta, ruleField("effect")) ?? "")})` };
  const text = match[2]!.trim();
  if (text === "") return { problem: "the body is empty; say what the rule means, in words a person and a reviewer can read" };
  const lists: Partial<Record<RuleFieldTarget, string[]>> = {};
  for (const field of RULE_FIELDS) {
    if (!field.list) continue;
    const values = list(fieldValue(meta, field));
    lists[field.target] = field.lowercase === true ? values.map(value => value.toLowerCase()) : values;
  }
  if (effect === "allow" && fieldValue(meta, ruleField("commands")) !== undefined) {
    if (!lists.commands?.length || lists.commands.some(command => !plainWords(command))) {
      return { problem: "An allow rule needs complete literal commands, one per comma-separated entry." };
    }
  }
  const name = fieldValue(meta, ruleField("name"));
  return {
    rule: {
      id,
      name: name?.trim() !== "" && name !== undefined ? name.trim() : id,
      effect,
      tools: lists.tools ?? [],
      commands: lists.commands ?? [],
      hosts: lists.hosts ?? [],
      paths: lists.paths ?? [],
      principals: lists.principals ?? [],
      agents: lists.agents ?? [],
      text,
    },
  };
}

function expandHome(path: string, home: string): string {
  return path === "~" || path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
}

export function hasFileTarget(tool: string): boolean {
  return ["read_file", "write_file", "edit_file", "list_dir", "browser_upload"].includes(tool);
}

function hostMatches(host: string, patterns: readonly string[]): boolean {
  const target = host.toLowerCase();
  return patterns.some(pattern => (pattern.startsWith("*.") ? target === pattern.slice(2) || target.endsWith(pattern.slice(1)) : target === pattern));
}

function hostOfInput(input: Record<string, unknown>): string | undefined {
  const url = typeof input.url === "string" ? input.url : undefined;
  if (url === undefined) return undefined;
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

/**
 * Whether a rule's structured matchers cover a call. A rule with no matchers covers nothing
 * here — its text still reaches the reviewer — and every matcher a rule states must hold.
 */
/** Who the turn is running for, when anybody: the person a rule can be written about. */
export interface RuleCaller {
  id?: string;
  name?: string;
  /** The agent making the call, for a rule with an `agent:` matcher (INV-1664). */
  agentId?: string;
  agentName?: string;
  onHostBox?: boolean;
  external?: boolean;
}

export function ruleMatches(
  rule: Rule,
  tool: string,
  input: Record<string, unknown>,
  caller?: RuleCaller
): boolean {
  const agents = rule.agents ?? [];
  const paths = rule.paths ?? [];
  if (rule.tools.length === 0 && rule.commands.length === 0 && rule.hosts.length === 0 && paths.length === 0 && rule.principals.length === 0 && agents.length === 0) return false;
  const matches = (values: readonly string[], id?: string, name?: string) => {
    if (!values.length) return true;
    if (rule.effect === "allow") return !!id && values.includes(id);
    return values.some(value => [id,name].some(s => !!s && s.toLowerCase() === value.toLowerCase()));
  };
  if (!matches(agents, caller?.agentId, caller?.agentName) || !matches(rule.principals, caller?.id, caller?.name)) return false;
  if (rule.tools.length > 0 && !rule.tools.includes("*") && !namesTool(rule.tools, tool)) return false; // a rule naming RunOnHost names local_run (INV-2394)
  if (rule.commands.length > 0) {
    const command = typeof input.command === "string" ? input.command : "";
    if (rule.effect === "allow") {
      // An opaque CLI can give any extra argument an effect. Only its declared invocation is covered.
      if (caller?.external || (tool !== "bash" && !isHostCommand(tool))) return false;
      if (!plainWords(command) || !rule.commands.includes(command)) return false;
    } else if (!rule.commands.some(prefix => command.trim().startsWith(prefix))) return false;
  }
  if (rule.hosts.length > 0) {
    // Only these built-ins consume a top-level URL as their destination. A caller
    // adding an unused field or an opaque service argument cannot earn an allow.
    if (rule.effect === "allow" && (caller?.external || !["WebFetch", "browser_open", "PoppyRequest"].includes(tool))) return false;
    const host = hostOfInput(input);
    if (host === undefined || !hostMatches(host, rule.hosts)) return false;
  }
  if (paths.length > 0) {
    if (rule.effect === "allow" && (caller?.external || !hasFileTarget(tool))) return false;
    const raw = input.path;
    if (typeof raw !== "string" || !raw) return false;
    const home = caller?.onHostBox === false ? DOCKER_HOME : homedir();
    // Boxd resolves a literal path. It never expands a shell tilde. Worktree
    // relative paths are anchored by dispatch. An unknown cwd cannot grant an allow.
    if (rule.effect === "allow" && !isAbsolute(raw)) return false;
    const path = resolve(expandHome(raw, home));
    if (!paths.some(dir => {
      const target = expandHome(dir, home);
      if (rule.effect === "allow" && !isAbsolute(target)) return false;
      const base = resolve(target);
      return path === base || path.startsWith(base.endsWith(sep) ? base : base + sep);
    })) return false;
  }
  return true;
}

const SEVERITY: Record<RuleEffect, number> = { deny: 3, ask: 2, allow: 1 };

/** The rule that decides a call: the strictest of those that match. */
export function decidingRule(
  rules: readonly Rule[],
  tool: string,
  input: Record<string, unknown>,
  caller?: RuleCaller
): Rule | undefined {
  let chosen: Rule | undefined;
  for (const rule of rules) {
    if (!ruleMatches(rule, tool, input, caller)) continue;
    if (chosen === undefined || SEVERITY[rule.effect] > SEVERITY[chosen.effect]) chosen = rule;
  }
  return chosen;
}

/** The rules as the reviewer reads them: a numbered list of standing instructions. */
export function renderRulesForReview(rules: readonly Rule[]): string[] {
  // Whose rule it is, said in the line a reviewer reads (INV-156): "allow" under one
  // person's name and "allow" for everybody are different standing instructions, and a
  // reviewer shown only the second would mark an ordinary refusal as a rule violation.
  return rules.map(rule => {
    const whose = (rule.principals.length > 0 ? ` for ${rule.principals.join(", ")}` : "") + ((rule.agents ?? []).length > 0 ? ` on ${rule.agents!.join(", ")}'s calls` : "");
    return `[${rule.id}] (${rule.effect}${whose}) ${rule.text}`;
  });
}

export class RuleStore {
  private rules: Rule[] = [];
  private problems: { id: string; problem: string }[] = [];
  private hash = "";

  constructor(
    private readonly dir: string = rulesDir(),
    /** Told once when the set of rules changes, with what it became — the audit row. */
    private readonly onChange: (change: { hash: string; ids: string[]; problems: { id: string; problem: string }[] }) => void = () => {},
    private readonly log: (line: string) => void = () => {},
    private readonly directory?: RuleDirectory,
    private readonly bindings = join(dir, ".subjects")
  ) {
    this.reload();
  }

  reload(): void {
    const rules: Rule[] = [];
    const problems: { id: string; problem: string }[] = [];
    if (existsSync(this.dir)) {
      for (const name of readdirSync(this.dir).filter(n => n.endsWith(".md")).sort()) {
        const id = name.slice(0, -".md".length);
        let content: string;
        try {
          content = readFileSync(join(this.dir, name), "utf8");
        } catch {
          problems.push({ id, problem: "unreadable" });
          continue;
        }
        const parsed = parseRuleFile(id, content);
        if (parsed.rule !== undefined) {
          try { rules.push(bindRule(parsed.rule, this.bindings, this.directory)); }
          catch { problems.push({ id, problem: "Cannot verify allowance identity. Check the roster, use exact registered ids and ensure the identity bindings directory is writable." }); }
        }
        else problems.push({ id, problem: parsed.problem ?? "invalid" });
      }
    }
    const hash = createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 16);
    const changed = hash !== this.hash;
    this.rules = rules;
    this.problems = problems;
    this.hash = hash;
    for (const problem of problems) this.log(`rule ${problem.id} ignored: ${problem.problem}`);
    if (changed) this.onChange({ hash, ids: rules.map(rule => rule.id), problems });
  }

  list(): Rule[] {
    return this.rules.map(rule => ({ ...rule }));
  }

  /** The hash of the rule set as loaded, the one the audit row names. */
  currentHash(): string {
    return this.hash;
  }

  /** Files that are not rules, so an operator finds out without grepping a log. */
  ignored(): { id: string; problem: string }[] {
    return [...this.problems];
  }

  /** `extra`: the calling agent's own settings as rules (INV-1664), decided with the operator's, strictest first. */
  decide(tool: string, input: Record<string, unknown>, caller?: RuleCaller, extra: readonly Rule[] = []): Rule | undefined {
    return decidingRule(extra.length === 0 ? this.rules : [...this.rules, ...extra], tool, input, caller);
  }

  forReview(): string[] {
    return renderRulesForReview(this.rules);
  }
}

/** The store's public face: what a holder that may be built before the store can ask (INV-1511). */
export type RuleReader = { [K in keyof RuleStore]: RuleStore[K] };

/**
 * The store, asked lazily, every method and every argument passed through (INV-1511). The gate is
 * built before the store; a hand-written stand-in cast to RuleStore once forwarded `decide`
 * without its caller — so a rule scoped to a person never matched — and had no `currentHash`, so
 * every mandate check threw. Typed as the store's own face, a missing method no longer compiles.
 */
export function lazyRuleStore(get: () => RuleStore | undefined): RuleReader {
  return {
    reload: () => get()?.reload(),
    list: () => get()?.list() ?? [],
    currentHash: () => get()?.currentHash() ?? "",
    ignored: () => get()?.ignored() ?? [],
    decide: (tool, input, caller, extra = []) => get()?.decide(tool, input, caller, extra) ?? decidingRule(extra, tool, input, caller),
    forReview: () => get()?.forReview() ?? [],
  };
}
