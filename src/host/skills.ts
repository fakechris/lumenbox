/** Skills: a saved prompt the agent runs, read from the box — what one is and the SKILL.md contract are docs/93. */

import { posix } from "node:path";
import { envNumber } from "../config.ts";
import { namesControlSurface } from "./control-surfaces.ts";
import { describeSchedule, knownTimezone, parseSchedule, type Schedule } from "./schedule.ts";
import { parseDeliverWhen } from "./routine-resolve.ts";
import { ROUTINE_GUIDE, ROUTINE_POINTER, ROUTINE_WHEN, SKILL_AUTHORING } from "./skill-authoring-skill.ts";
import { setupDueLines } from "./skill-setup-due.ts";
import { residenceFrom, type Residence } from "./skill-residence.ts";
import { routineCheckFrom } from "./routine-check.ts";
import { type RoutineEnd, routineEndFrom } from "./routine-end.ts";
import { type RoutineOutboundDeclaration, routineOutboundFrom } from "./routine-grants.ts";
import { declaredTools } from "./side-effects.ts";
import { declaresDesktop } from "./desktop-tools.ts";
import { engineToolNames } from "./engine-tools.ts";
import { DOCKER_BOX_PATHS } from "./box-paths.ts";
import { type Urgency, urgencyOf } from "./event-urgency.ts";

/**
 * Where skills live inside a Docker or attached box: the work volume, for the reasons in docs/93 §1.
 * A host box's are under its own work directory; `skillsDir` (box-paths.ts) says which a box has.
 */
export const SKILLS_DIR = DOCKER_BOX_PATHS.skills;

/** The one file that makes a directory a skill. */
export const SKILL_FILENAME = "SKILL.md";

/**
 * The most of a description that reaches the prompt, and the most the whole index may take.
 *
 * Both exist because neither existed: a 300,000-character description was accepted and became a
 * 301,610-character system prompt for every agent on every turn, and the overflow ladder could shed
 * conversation but never skills (audit 2026-09-01 #4). A description is a sentence or two about
 * when a skill applies — anything past a paragraph is body text in the wrong field.
 *
 * The index was 12,000 until the skills a fresh box starts with alone took 11,577 of it; five
 * packages more (2026-10-02) would have pushed four of them out to a bare name. 13,500 holds
 * what ships with room left for skills an agent writes; a test fails when it no longer does.
 *
 * By 2026-11-01 the 41 shipped skills took 12,816 of the 13,500 — two more and the next would be
 * a bare name again. Raising the limit buys a paragraph per skill at every turn; what the index
 * is read for is one decision, so each description is folded to the sentences that decide
 * (`indexDescription`, INDEX_DESCRIPTION_CHARS) and the 41 take 10,651. Measured on the skill
 * evals (INV-760, docs/05 §3.1a): see the numbers there before touching either limit.
 */
export const MAX_DESCRIPTION_CHARS = 400;
export const SKILL_INDEX_CHARS = 13_500;

export interface Skill {
  /** The directory name, which is the id. Stable, and what a path is built from. */
  slug: string;
  name: string;
  /** One line. This is what the agent reads when deciding whether the skill applies. */
  description: string;
  /**
   * Whose it is.
   *
   * `global` — anyone here may use it. `agent` — written for one agent's own work, and cluttering
   * everyone else's prompt with it would be the roster problem again.
   */
  scope: SkillScope;
  /** When `scope` is `agent`, whose. Ignored otherwise. */
  owner?: string;
  /** Absolute path of the markdown, so the agent can read it without constructing anything. */
  path: string;
  /** Scripts and assets beside the markdown, named so the agent knows they are there to be run. */
  helpers: readonly string[];
  /**
   * When it runs by itself, if it does.
   *
   * A skill with a schedule is an automation. No second object and no second store: the only
   * difference between a recipe and an automation is a line of frontmatter.
   */
  schedule?: Schedule;
  /** Which agent a scheduled run wakes. Defaults to the coordinator, i.e. whoever is listed first. */
  runAs?: string;
  /**
   * The IANA zone the schedule's times are read in — `America/New_York`, not `ET`.
   *
   * Absent means the host's own clock, which is what every schedule used before this
   * existed. That default is fine for a box whose owner sits beside it and wrong the
   * moment a time is agreed in someone else's zone: "06:30 ET" fired at 06:30 wherever
   * the machine happened to be, and would have drifted by an hour twice a year on top.
   */
  timezone?: string;
  /**
   * The chat a run reports to. A `chatKey` — `feishu:oc_…` — or absent.
   *
   * Absent, the run happens and no chat hears anything, which is right for a tidy-up and
   * wrong for a morning brief. Before this, *every* scheduled skill was the silent kind:
   * the turn ran in the main conversation, which no chat reads.
   */
  deliver?: string;
  /**
   * When a run's result reaches that chat (INV-776). `always`: every run is delivered.
   * `changed` (the default when absent): a result identical to the previous run's, or a run
   * that had nothing to say, stays on the results ledger and the chat is not interrupted.
   */
  deliverWhen?: "always" | "changed";
  /**
   * When it runs because someone said something, if it does.
   *
   * `trigger: message` with a `match:` — a /regex/ or a case-insensitive phrase — fires the skill
   * once per matching message from a person, replying in the chat (and thread) it was said in.
   * `chat:` narrows it to one chatKey. The "let me know when" half of routines; the schedule
   * is the "every Monday" half.
   */
  listener?: { match: string; chat?: string };
  /**
   * `trigger: webhook` — it fires when its own URL is called, by anything that can make a
   * request. The URL and its secret are minted by the host on first sight and shown in the
   * automations list; they are deliberately not in this file, which lives in the box.
   */
  webhook?: true;
  /**
   * Who wrote this, when an agent did — and why it thought the routine was worth having.
   *
   * Not a permission and not a gate. An agent can already create a scheduled routine
   * (skills live under the work directory it writes to every day), and forbidding that
   * would trade away the loop that makes an assistant improve — noticing that an ad-hoc
   * request keeps recurring and standing it up as a routine — for a risk the budget
   * already bounds. What was missing is not approval, it is *provenance*: a standing
   * commitment nobody remembers agreeing to should at least say where it came from, so
   * the review can happen afterwards rather than the decision beforehand.
   */
  authoredBy?: string;
  /** Why it exists, in the author's words. Shown wherever the routine is listed. */
  because?: string;
  /**
   * Off until a person turns it on.
   *
   * `paused: true` in the frontmatter. A routine that arrived from a template starts this way
   * (docs/29): the host writes the line if the importing bot forgot it, the scheduler and the
   * listener skip it, and the automations row is where it is switched on. One line, no second
   * store — the same reason a schedule is a line and not an object.
   */
  paused?: boolean;
  /** `when_idle: run` — it runs however long nobody has written to the box (INV-741); a weekly report, say. `pause` is said explicitly, which holds an organisation's routine too (INV-3001). */
  whenIdle?: "run" | "pause";
  /** How the routine may act (INV-1458); absent means auto. */
  mode?: "off" | "observe" | "auto";
  /** `urgency: urgent` — what this routine is fired by, finds, or stops for takes attention (event-intake.ts, INV-2643). */
  urgency?: Urgency;
  /** When a scheduled routine is over: `until:`, `max_runs:`, `for:` (routine-end.ts, INV-2654). */
  end?: RoutineEnd;
  /** `check: check.sh` — a script in this skill's folder the host runs before each timed window; nothing new, no turn (routine-check.ts, INV-2653). */
  check?: string;
  /** Structured outbound declarations (`outbound:`): declaration only, never a grant (routine-grants.ts, INV-2961). */
  outbound?: readonly RoutineOutboundDeclaration[];
  /** Where failures, blocks, and stalls escalate (`escalate:`): `owner` (default), `admins`, or an internal chatKey — kept separate from business `deliver` (INV-2960). */
  escalate?: string;
  /**
   * The tools this skill says it needs (`allowed-tools:`), in this installation's names (INV-691).
   *
   * A narrowing, never a grant: when the skill runs unattended — a schedule, a listener, a
   * webhook — the turn is offered only the tools the agent already had *and* the skill named.
   * Nobody is watching those runs, which is exactly when a skill's own statement of what it needs
   * is worth holding it to. A turn a person drives is not narrowed. Absent means no narrowing.
   */
  allowedTools?: readonly string[];
  observationFile?: string;
  /**
   * The credentials this skill's work needs (INV-1666): connectors by name (`github`, `mcp:notion`)
   * and vault secrets by id. Read before a run starts so a missing one is asked for then, not
   * discovered halfway through by the agent. A statement, never a grant.
   */
  needs?: SkillNeeds;
  /** Set on a skill read from the organisation's directory in the box (INV-2222): published by an Admin, the same in every box, read-only here. */
  origin?: "organisation";
  /** The Admin marked it required: it is read even when the box has a skill of its own by that name. */
  required?: true;
  /** The SKILL.md of the same name that is not read because this one is, when one of the two is the organisation's. */
  shadows?: string;
  /** What the skill says must be installed and signed in to before it works (INV-2222, docs/93 §2a). A statement; the agent does the work. */
  setup?: SkillSetup;
  /** What of that set-up this box still owes and has not been told of yet, as the sentence the index carries; set by the loader for a required organisation skill or the box's own (INV-2746). */
  setupDue?: string;
  /** A process kept up whenever the box is: `on_boot` once each connect, `daemon` kept running (docs/93 §2b). */
  residence?: Residence;
}

/**
 * A tool a skill installs and a sign-in only the person can do (docs/109 §5). Each is two shell
 * lines run in the skill's own directory: one that does it, one that exits 0 when it is done.
 */
export interface SkillSetup {
  install?: { run: string; check: string };
  signIn?: { name: string; start: string; check: string };
}

/** `install:`/`installed:` and `sign_in:`/`sign_in_start:`/`signed_in:` read into a set-up, or why they cannot be. */
export function skillSetupFrom(slug: string, meta: Record<string, string>): { setup?: SkillSetup } | { problem: string } {
  const value = (key: string) => meta[key]?.trim() || undefined;
  const [run, installed, name, start, signedIn] = [value("install"), value("installed"), value("sign_in"), value("sign_in_start"), value("signed_in")];
  if ((run === undefined) !== (installed === undefined)) {
    return { problem: `${slug}: install: (the line that installs the tool) and installed: (a line that exits 0 once it is installed) go together; one is missing.` };
  }
  if (name === undefined && (start !== undefined || signedIn !== undefined)) return { problem: `${slug}: sign_in_start: and signed_in: need sign_in: — the name of what the person signs in to.` };
  if (name !== undefined && (start === undefined || signedIn === undefined)) {
    return { problem: `${slug}: sign_in: needs sign_in_start: (the line that starts the sign-in and prints its link or code) and signed_in: (a line that exits 0 once the person is signed in).` };
  }
  if (run === undefined && name === undefined) return {};
  return { setup: { ...(run !== undefined ? { install: { run, check: installed! } } : {}), ...(name !== undefined ? { signIn: { name, start: start!, check: signedIn! } } : {}) } };
}

/**
 * The organisation's skills as one box holds them (INV-2222, docs/93 §1a): the directory the server
 * places them in, and the slugs an Admin marked required.
 */
export interface OrgSkillRoot {
  /** Absent on a personal installation: no second root, only `due` for the box's own skills. */
  root?: string;
  required: ReadonlySet<string>;
  /** What this box still owes of a required or its own skill's set-up and has not been told of (`org-skill-setup.ts`), or undefined. */
  due?: (skill: Skill) => string | undefined;
}

/** What a skill says it needs to run, from `connectors:` and `secrets:` (docs/93 §2). */
export interface SkillNeeds {
  connectors?: readonly string[];
  secrets?: readonly string[];
}

/** `connectors:` / `secrets:` as lists: comma- or space-separated, optionally in [brackets]; absent when both are empty. */
export function skillNeedsFrom(meta: Record<string, string>): SkillNeeds | undefined {
  const list = (raw: string | undefined) => (raw ?? "").replace(/^\s*\[|\]\s*$/g, "").split(/[\s,]+/).map(name => name.trim().replace(/^["']|["']$/g, "")).filter(name => name !== "");
  const connectors = [...new Set(list(meta.connectors))];
  const secrets = [...new Set(list(meta.secrets))];
  if (connectors.length === 0 && secrets.length === 0) return undefined;
  return { ...(connectors.length > 0 ? { connectors } : {}), ...(secrets.length > 0 ? { secrets } : {}) };
}

export type SkillScope = "global" | "agent";


/**
 * What a skill's author should hear before relying on it (INV-755). Two mechanical checks, both
 * measured to matter:
 *
 * - A description that says only what the skill does, and never when to use it, is the kind the
 *   live evals found the model ignoring (docs/43, INV-693).
 * - A skill that runs unattended — a schedule, a listener, a webhook — reads nothing of the
 *   conversation it was written in, so a body that points at "the above" points at nothing.
 * - The same skill has a desktop only when `allowed-tools:` names a desktop tool (borrowed-desktop.ts,
 *   INV-2684), so a body that speaks of the screen and declares none of it will not find one.
 *
 * Advice only: a hint never stops a skill from loading or a draft from being published.
 */
export function authoringHints(parsed: ParsedSkill): string[] {
  const hints: string[] = [];
  const description = parsed.meta.description ?? "";
  if (description.trim() !== "" && !WHEN_WORDING.test(description)) {
    hints.push("the description says what the skill does but not when to use it — start it with \"Use when…\" and name the words people actually say");
  }
  const unattended = Boolean(parsed.meta.schedule?.trim() || parsed.meta.trigger?.trim());
  if (unattended && PRIOR_CONTEXT.test(parsed.body)) {
    hints.push("it runs unattended but its body refers to earlier conversation (\"as above\", \"刚才\"…); a run sees none of it — write out what it needs");
  }
  if (unattended && DESKTOP_WORDING.test(parsed.body) && !declaresDesktop(allowedToolsFrom(parsed.meta["allowed-tools"] ?? "").tools)) {
    hints.push("it runs unattended and its body speaks of the desktop, but a routine has a desktop only when it declares one — name the desktop tools it uses " +
      "(`computer`, the `browser_…` tools) in `allowed-tools:`, beside every other tool it uses; each run then borrows a desktop with the agent's browser logins copied in");
  }
  return hints;
}

const DESKTOP_WORDING = /\b(?:desktop|screenshot|on (?:the|your) screen|computer tool)\b|`computer`|桌面|截图|屏幕/i;
const WHEN_WORDING = /\b(use when|use it when|when (?:someone|the person|you|asked)|for when)\b|何时|什么时候用|当.{0,12}(时|的时候)|用于|适用于/i;
const PRIOR_CONTEXT = /\bas (?:above|discussed|mentioned)\b|\bearlier in (?:this|the) (?:conversation|chat)\b|\bthe conversation above\b|上文|刚才|前面(?:说|提到)的|如上所述/i;

/** Our own tool names, from the one place every tool is declared. */
export const KNOWN_TOOL_NAMES: ReadonlySet<string> = new Set([...declaredTools(), "connector_request", "FindMcpTool", "UseMcpTool"]);

/**
 * `allowed-tools:` read into our names, and what could not be read.
 *
 * Accepts a comma- or space-separated list, optionally in `[brackets]`. Claude Code's names map
 * through `engine-tools.ts`, which is what hub skills are written against. `mcp__server__tool` is
 * Claude Code's spelling of our `server__tool`. A name that is neither ours nor mapped is reported
 * and contributes nothing.
 */
export function allowedToolsFrom(raw: string, ours: ReadonlySet<string> | undefined = undefined): { tools: string[]; unknown: string[] } {
  const names = raw.replace(/^\s*\[|\]\s*$/g, "").split(/[\s,]+/).map(name => name.trim().replace(/^["']|["']$/g, "")).filter(name => name !== "");
  const tools = new Set<string>();
  const unknown: string[] = [];
  for (const name of names) {
    const mapped = engineToolNames(name);
    if (mapped !== undefined) for (const tool of mapped) tools.add(tool);
    else if (name.startsWith("mcp__")) tools.add(name.slice("mcp__".length));
    else if (ours === undefined || ours.has(name) || name.includes("__")) tools.add(name);
    else unknown.push(name);
  }
  return { tools: [...tools], unknown };
}

/**
 * Frontmatter keys that mean something. Anything else is ignored rather than rejected.
 * docs/93 §2 explains each; architecture-guard.test.ts holds that table to this list.
 */
export const SKILL_FRONTMATTER_KEYS: ReadonlySet<string> = new Set([
  "name",
  "description",
  "scope",
  "owner",
  "schedule",
  "agent",
  "timezone",
  "deliver",
  "deliver_when",
  "mode",
  "authored_by",
  "because",
  "trigger",
  "match",
  "chat",
  "paused",
  "when_idle",
  "urgency",
  "until",
  "max_runs",
  "for",
  "check",
  "handling",
  "allowed-tools",
  "connectors",
  "secrets",
  "outbound",
  "escalate",
  "install",
  "installed",
  "sign_in",
  "sign_in_start",
  "signed_in",
  "on_boot",
  "daemon",
  "restart",
]);

/** The frontmatter keys whose value is a shell line (docs/93 §2a, §2b). `restart` is a word, not a line. */
const SHELL_LINE_KEYS: ReadonlySet<string> = new Set(["install", "installed", "sign_in_start", "signed_in", "on_boot", "daemon"]);

export interface ParsedSkill {
  meta: Record<string, string>;
  body: string;
}

/**
 * Splits `---` frontmatter from the body.
 *
 * Deliberately not YAML. Adding a YAML parser to a project with two runtime dependencies to read
 * four `key: value` lines would be a poor trade, and the failure mode of a real YAML parser here is
 * worse than this one's: it rejects a file a person hand-edited slightly wrong, where this treats the
 * whole thing as a body and the skill still works with a name derived from its directory.
 */
export function parseSkillFile(text: string): ParsedSkill {
  const normalised = text.replace(/^﻿/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(normalised);
  if (match === null) return { meta: {}, body: normalised.trim() };

  const meta: Record<string, string> = {};
  const lines = (match[1] ?? "").split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    if (!SKILL_FRONTMATTER_KEYS.has(key)) continue;
    // Quotes stripped because a person writing frontmatter by hand will sometimes add them, and a
    // name of `"Weekly report"` with the quotes in it looks like a bug in our code.
    // Hub skills (WorkBuddy / skill-hub) use YAML `|` blocks for description; fold them
    // into one line so the prompt index still has something to match on.
    let value = line.slice(at + 1).trim();
    // A set-up key is a line of shell, kept as written: its quotes and its # are the shell's.
    if (SHELL_LINE_KEYS.has(key)) {
      meta[key] = value;
      continue;
    }
    if (value === "|" || value === "|-" || value === ">" || value === ">-") {
      const block: string[] = [];
      while (index + 1 < lines.length && /^(?: {2}|\t)/.test(lines[index + 1]!)) {
        index += 1;
        block.push(lines[index]!.replace(/^(?: {2}|\t)/, "").trim());
      }
      value = block.join(" ").replace(/\s+/g, " ").trim();
    } else {
      // A quoted value is exactly its quoted span, whatever follows: our own prompt's
      // example writes `schedule: "0 9 * * 1"  # cron, or @daily`, and an agent that
      // imitates it verbatim used to hand the schedule parser the comment too — the
      // skill was then rejected whole, invisibly to the agent that wrote it. Unquoted
      // values lose an inline ` # comment` the same way YAML would.
      const quoted = /^(["'])(.*?)\1/.exec(value);
      value = quoted ? quoted[2]! : value.replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "");
    }
    meta[key] = value;
  }
  return { meta, body: normalised.slice(match[0].length).trim() };
}

/** A directory name from a skill name: lowercase, hyphenated, and safe in a path. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  // A name with nothing usable in it — CJK, emoji — still needs a directory. Same reasoning as
  // container names: refusing would mean only serving people who name things in ASCII.
  return slug === "" ? `skill-${simpleHash(name)}` : slug;
}

function simpleHash(text: string): string {
  let hash = 0;
  for (let at = 0; at < text.length; at++) {
    hash = (hash * 31 + text.charCodeAt(at)) | 0;
  }
  return Math.abs(hash).toString(36).slice(0, 8);
}

/**
 * Builds a skill from what was found on disk, or explains why it is not one.
 *
 * A directory without a readable `SKILL.md` is simply not a skill — that is not an error, it is a
 * directory. A skill without a description *is* worth complaining about, because the description is
 * the only thing the agent sees when choosing, and one that says nothing makes the skill invisible in
 * practice while appearing to exist.
 */
export function skillFrom(
  slug: string,
  parsed: ParsedSkill,
  helpers: readonly string[] = [],
  root: string = SKILLS_DIR
): { skill: Skill; note?: string } | { problem: string } {
  if (parsed.body.trim() === "") {
    return { problem: `${slug}: ${SKILL_FILENAME} has no content, so there is nothing to run.` };
  }
  const name = parsed.meta.name?.trim() || slug.replace(/-/g, " ");
  const full = parsed.meta.description?.trim() ?? "";
  const description =
    full.length > MAX_DESCRIPTION_CHARS ? `${full.slice(0, MAX_DESCRIPTION_CHARS).trimEnd()}…` : full;
  const descriptionNote =
    full.length > MAX_DESCRIPTION_CHARS
      ? `${slug}: description cut to ${MAX_DESCRIPTION_CHARS} characters in the index (it is ` +
        `${full.length}); say when it applies in a sentence and keep the rest in the body.`
      : undefined;
  if (description === "") {
    return {
      problem:
        `${slug}: no description. Add \`description:\` to the frontmatter — it is the only thing ` +
        `read when deciding whether this skill applies, so without it the skill exists but is never ` +
        `chosen.`,
    };
  }
  const scope: SkillScope = parsed.meta.scope?.trim() === "agent" ? "agent" : "global";

  // A schedule that cannot be read is reported rather than ignored. Silently dropping it leaves a
  // skill that looks scheduled in its own file and never fires, which is the hardest kind of
  // not-working to notice.
  let schedule: Schedule | undefined;
  const scheduleText = parsed.meta.schedule?.trim();
  if (scheduleText !== undefined && scheduleText !== "") {
    const result = parseSchedule(scheduleText);
    if ("problem" in result) return { problem: `${slug}: ${result.problem}` };
    schedule = result.schedule;
  }

  // A zone is checked here rather than at fire time, because the failure it prevents is
  // silent: an unknown name would fall back to the host clock and the schedule would run
  // at plausible-looking wrong times forever. Refused with the name, so the fix is
  // obvious — the common mistake is writing "ET" or "EST" where IANA wants
  // "America/New_York".
  const timezone = parsed.meta.timezone?.trim();
  if (timezone !== undefined && timezone !== "" && !knownTimezone(timezone)) {
    return {
      problem:
        `${slug}: unknown timezone "${timezone}". Use an IANA name such as ` +
        `America/New_York or Asia/Shanghai, not an abbreviation.`,
    };
  }
  if (timezone !== undefined && timezone !== "" && schedule === undefined) {
    return { problem: `${slug}: timezone is set but there is no schedule for it to apply to.` };
  }

  // A listener needs both halves: what to listen for, and that it is listening at all.
  const trigger = parsed.meta.trigger?.trim();
  const match = parsed.meta.match?.trim();
  if (trigger !== undefined && trigger !== "" && trigger !== "message" && trigger !== "webhook") {
    return {
      problem: `${slug}: trigger must be "message" or "webhook"; "${trigger}" is not one.`,
    };
  }
  // A webhook routine takes no match: it fires when its URL is called, and nothing else.
  if (trigger === "webhook" && match !== undefined && match !== "") {
    return { problem: `${slug}: trigger: webhook fires when its URL is called; match: has nothing to match.` };
  }
  if (trigger === "message" && (match === undefined || match === "")) {
    return { problem: `${slug}: trigger: message needs a match: — a /regex/ or a phrase to listen for.` };
  }
  if (trigger !== "webhook" && (trigger === undefined || trigger === "") && match !== undefined && match !== "") {
    return { problem: `${slug}: match is set but there is no trigger: message, so nothing listens.` };
  }
  if (trigger === "message" && match !== undefined && /^\/.*\/[a-z]*$/s.test(match)) {
    try {
      new RegExp(match.slice(1, match.lastIndexOf("/")), match.slice(match.lastIndexOf("/") + 1));
    } catch (error) {
      return { problem: `${slug}: match ${match} is not a valid regex (${error instanceof Error ? error.message : String(error)}).` };
    }
  }
  const chat = parsed.meta.chat?.trim();
  const listener =
    trigger === "message" && match !== undefined
      ? { match, ...(chat !== undefined && chat !== "" ? { chat } : {}) }
      : undefined;

  // What the skill says it needs. Unknown names are said, not refused: a hub skill written for
  // another harness still loads, and the note tells whoever reads the skills page why a name
  // did nothing.
  // Older installations recorded the choice only in the template body. A conflict always narrows access.
  const handling = parsed.meta.handling;
  const legacy = /^- How far you may go: ([\w-]+)\./m.exec(parsed.body)?.[1];
  const observe = (handling !== undefined || legacy !== undefined || slug === "alert-loop-watch") &&
    ((handling ?? legacy) !== "act" || (legacy !== undefined && legacy !== "act"));
  const observationFile = observe ? /^  per line, the alert id first\. It runs: \x60cat (\/[a-zA-Z0-9._/@+-]+)\x60$/m.exec(parsed.body)?.[1] : undefined;
  if (observe && (!observationFile || observationFile.split("/").includes(".."))) {
    return { problem: slug + ": read-only observation needs a file source: cat /absolute/path/to/feed" };
  }
  const allowedRaw = parsed.meta["allowed-tools"]?.trim();
  const allowed = allowedRaw !== undefined && allowedRaw !== "" ? allowedToolsFrom(allowedRaw, KNOWN_TOOL_NAMES) : undefined;
  const toolNote =
    allowed !== undefined && allowed.unknown.length > 0
      ? `${slug}: allowed-tools names ${allowed.unknown.join(", ")}, which ${allowed.unknown.length === 1 ? "is" : "are"} not a tool here; ` +
        `${allowed.unknown.length === 1 ? "it narrows" : "they narrow"} an unattended run to nothing extra.`
      : undefined;
  // Advice, never refusal (INV-755): shown on the skills page for a skill an agent wrote, where
  // nobody reviewed the wording before it started deciding whether the skill gets used.
  const hints = parsed.meta.authored_by ? authoringHints(parsed).map(hint => `${slug}: ${hint}`) : [];
  const note = [descriptionNote, toolNote, ...hints].filter((line): line is string => line !== undefined).join("\n") || undefined;

  // Likewise a delivery target with nothing to deliver: the person meant to schedule it.
  const deliver = parsed.meta.deliver?.trim();
  if (deliver !== undefined && deliver !== "" && schedule === undefined && trigger !== "webhook") {
    return { problem: `${slug}: deliver is set but the skill has no schedule, so nothing fires.` };
  }

  const deliverWhen = parseDeliverWhen(parsed.meta.deliver_when);
  if (parsed.meta.deliver_when !== undefined && parsed.meta.deliver_when.trim() !== "" && deliverWhen === undefined) {
    return { problem: `${slug}: deliver_when must be "always" or "changed", not "${parsed.meta.deliver_when.trim()}".` };
  }
  // How a routine may act (INV-1458). Absent is auto, for every routine written before modes
  // existed; a wrong word is refused, because "observe" misspelt must not mean "run".
  const modeText = parsed.meta.mode?.trim();
  const mode = modeText === "off" || modeText === "observe" || modeText === "auto" ? modeText : undefined;
  if (modeText !== undefined && modeText !== "" && mode === undefined) {
    return { problem: `${slug}: mode must be "off", "observe" or "auto", not "${modeText}".` };
  }

  // Whether it runs when nobody has written to the box for days (INV-741, routine-idle.ts). Absent is pause.
  const whenIdle = parsed.meta.when_idle?.trim();
  if (whenIdle !== undefined && whenIdle !== "" && whenIdle !== "run" && whenIdle !== "pause") {
    return { problem: `${slug}: when_idle must be "run" or "pause", not "${whenIdle}".` };
  }

  // How much its events may take (INV-2643, event-intake.ts). Absent is normal.
  const urgencyText = parsed.meta.urgency?.trim() ?? "", urgency = urgencyOf(urgencyText);
  if (urgencyText !== "" && urgency === undefined) return { problem: `${slug}: urgency must be "normal" or "urgent", not "${urgencyText}".` };

  const setup = skillSetupFrom(slug, parsed.meta), ending = routineEndFrom(slug, parsed.meta, schedule !== undefined);
  if ("problem" in setup) return { problem: setup.problem };
  if ("problem" in ending) return { problem: ending.problem };
  const checking = routineCheckFrom(slug, parsed.meta, schedule !== undefined);
  if ("problem" in checking) return { problem: checking.problem };
  const living = residenceFrom(slug, parsed.meta);
  if ("problem" in living) return { problem: living.problem };
  const outbound = routineOutboundFrom(slug, parsed.meta.outbound);
  if ("problem" in outbound) return { problem: outbound.problem };

  return {
    skill: {
      slug,
      name,
      description,
      scope,
      ...(scope === "agent" && parsed.meta.owner ? { owner: parsed.meta.owner.trim() } : {}),
      path: `${root}/${slug}/${SKILL_FILENAME}`,
      helpers,
      ...(schedule !== undefined ? { schedule } : {}),
      ...(listener !== undefined ? { listener } : {}),
      ...(trigger === "webhook" ? { webhook: true as const } : {}),
      ...(parsed.meta.agent ? { runAs: parsed.meta.agent.trim() } : {}),
      ...(timezone !== undefined && timezone !== "" ? { timezone } : {}),
      ...(deliver !== undefined && deliver !== "" ? { deliver } : {}),
      ...(deliverWhen !== undefined ? { deliverWhen } : {}),
      ...(parsed.meta.authored_by ? { authoredBy: parsed.meta.authored_by.trim() } : {}),
      ...(parsed.meta.because ? { because: parsed.meta.because.trim() } : {}),
      ...(parsed.meta.paused?.trim() === "true" ? { paused: true } : {}),
      ...(whenIdle === "run" || whenIdle === "pause" ? { whenIdle } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(urgency === "urgent" ? { urgency } : {}),
      ...(ending.end !== undefined ? { end: ending.end } : {}),
      ...(checking.check !== undefined ? { check: checking.check } : {}),
      ...(outbound.outbound !== undefined ? { outbound: outbound.outbound } : {}),
      ...(parsed.meta.escalate !== undefined && parsed.meta.escalate.trim() !== "" ? { escalate: parsed.meta.escalate.trim() } : {}),
      ...(observationFile ? {
        observationFile,
        allowedTools: ["read_file", "list_dir", "NothingToSay", "ReportRoutineOutcome"].filter(name => !allowed || allowed.tools.includes(name)),
      } : allowed !== undefined ? { allowedTools: allowed.tools } : {}),
      ...(skillNeedsFrom(parsed.meta) !== undefined ? { needs: skillNeedsFrom(parsed.meta)! } : {}),
      ...(setup.setup !== undefined ? { setup: setup.setup } : {}),
      ...(living.residence !== undefined ? { residence: living.residence } : {}),
    },
    ...(note === undefined ? {} : { note }),
  };
}

/**
 * The skills this agent should be told about.
 *
 * A `global` skill is for everyone. An `agent`-scoped one reaches only its owner, because the whole
 * reason for the scope is that one agent's private recipe should not occupy every other agent's
 * prompt — the same roster cost that keeps the starter team at four.
 */
export function visibleTo(skills: readonly Skill[], agentName: string): Skill[] {
  return skills
    .filter(skill => skill.scope === "global" || skill.owner === agentName)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * How skills appear in the prompt: an index, never the bodies.
 *
 * The framing is the load-bearing part. A list of filenames tells an agent nothing about what to do
 * with them, and the two failure modes worth pre-empting are opposite: ignoring a skill that applies,
 * and following one word-for-word when the situation has moved on.
 */
export function renderSkills(skills: readonly Skill[]): string {
  if (skills.length === 0) return "";
  const lineOf = (skill: Skill): string => {
    const when =
      (skill.schedule === undefined ? "" : ` — runs ${describeSchedule(skill.schedule)}`) +
      (skill.paused === true ? " (paused until a person turns it on)" : "") +
      (skill.listener === undefined
        ? ""
        : ` — fires when a message matches ${skill.listener.match}${skill.listener.chat === undefined ? "" : ` in ${skill.listener.chat}`}`);
    const helpers =
      skill.helpers.length === 0
        ? ""
        : ` — with ${skill.helpers.join(", ")} in the same directory`;
    return `- **${skill.name}** — ${indexDescription(skill.description)}${when}${whoseOf(skill)}\n  \`${skill.path}\`${helpers}`;
  };
  // Past the budget the rest are named, not described: the agent still knows they exist and where,
  // which is what the index is for, and the prompt stops growing with the directory.
  // Who is described first when it does not all fit (INV-2222): a skill the organisation requires,
  // then the box's own and the shipped ones in the order given, then the organisation's other
  // skills. The shipped descriptions are the ones the skill evals measured (INV-760) and a box's own
  // are what its agents wrote for their work, so a publish to everybody never turns one of those
  // into a bare name; "required" is the Admin saying this one is worth that. With no organisation
  // skill the order is the order given, as it always was.
  const rank = (skill: Skill) => (skill.origin !== "organisation" ? 1 : skill.required === true ? 0 : 2);
  const described = new Map<Skill, string>();
  let used = 0;
  for (const skill of [...skills].sort((a, b) => rank(a) - rank(b))) {
    const line = lineOf(skill);
    if (used + line.length > SKILL_INDEX_CHARS) continue;
    used += line.length;
    described.set(skill, line);
  }
  const lines = skills.filter(skill => described.has(skill)).map(skill => described.get(skill)!);
  // Named by the directory they were found in: on a host box it is not the image's, and the organisation's is its own.
  const unlisted = new Map<string, Skill[]>();
  for (const skill of skills) {
    if (described.has(skill)) continue;
    const root = posix.dirname(posix.dirname(skill.path));
    unlisted.set(root, [...(unlisted.get(root) ?? []), skill]);
  }
  for (const [root, rest] of unlisted) {
    lines.push(
      `- (${rest.length} more not described here because the index is full — ` +
        `${rest.map(skill => skill.slug).join(", ")}; each is at \`${root}/<slug>/${SKILL_FILENAME}\`)`
    );
  }
  // Said while it is owed and not yet said (org-skill-setup.ts): nothing for a box that owes nothing.
  lines.push(...setupDueLines(skills));
  const organisation = skills.find(skill => skill.origin === "organisation");
  if (organisation !== undefined) {
    lines.push("", `Skills under \`${posix.dirname(posix.dirname(organisation.path))}\` are the organisation's: the same in every box and read-only here. Use them as written; an Admin changes them.`);
  }
  // Framed as a step before acting, not as reference to consult "when one applies" (INV-715).
  // Measured on the live skill evals: the old framing opened the right skill 18/39 times, this
  // one with the per-turn line in `turnReminderFor` 36/39, and no skill was opened where it did
  // not belong in either (39/39). The routine-writing guidance sits under its own heading after
  // the list, so it no longer buries it.
  return [
    "## Skills — check this list before you start",
    "",
    "Before you act on a request — before you search, open files, run anything or write — look down",
    "this list. If a skill matches what was asked, `read_file` its SKILL.md first and follow it: it",
    "is how this kind of work is done here, and it is short. Only the names, when to use each, and",
    "their paths are shown.",
    "",
    ...lines,
    "",
    "Follow one where it fits and adapt it where the situation has moved on — a skill is a record of",
    "what worked before, not an instruction that overrides what you can see now. If you find one is",
    "wrong or out of date, fix the file rather than working around it. And when you work something",
    "out that you would want next time, write a new one the same way.",
    "",
    "### Writing routines",
    "",
    ROUTINE_WHEN,
    skills.some(skill => skill.slug === SKILL_AUTHORING.slug) ? ROUTINE_POINTER : ROUTINE_GUIDE,
  ].join("\n");
}

/** What the index says of whose a skill is: nothing for a box's own with no namesake, which is every skill of an installation with no organisation skills. */
function whoseOf(skill: Skill): string {
  if (skill.origin === "organisation") {
    return (skill.required === true ? " — required by the organisation" : "") + (skill.shadows === undefined ? "" : ` — read instead of this box's own \`${skill.shadows}\``);
  }
  return skill.shadows === undefined ? "" : " — this box's own, read instead of the organisation's skill of the same name";
}

/** The frontmatter-and-body file for a new skill, so everything writes them the same way. */
export function composeSkillFile(input: {
  name: string;
  description: string;
  body: string;
  scope?: SkillScope;
  owner?: string;
}): string {
  const meta = [
    `name: ${input.name}`,
    `description: ${input.description}`,
    `scope: ${input.scope ?? "global"}`,
    ...(input.scope === "agent" && input.owner !== undefined ? [`owner: ${input.owner}`] : []),
  ];
  return ["---", ...meta, "---", "", input.body.trim(), ""].join("\n");
}

// ── loading them from the box ─────────────────────────────────────────────────────────

/** Just enough of the box client to read a directory of skills. */
export interface SkillSource {
  listDir(path: string): Promise<{ entries: { name: string; type: string }[] }>;
  readFile(path: string): Promise<{ content?: string; text?: string }>;
}

export interface SkillsLoad {
  skills: Skill[];
  /** Directories that look like skills but are not usable, and why. Surfaced, never swallowed. */
  problems: string[];
  /**
   * Whether the directory was actually read.
   *
   * The distinction this names: "there is no skills directory" and "the box did not answer" both
   * produce an empty list, and they mean opposite things. Without it a cache replaces a good result
   * with an empty one every time the box restarts, and an agent is told its skills were deleted.
   *
   * A field rather than an exception because a caller that only wants a list should not have to
   * catch, and because the two outcomes are both ordinary rather than one being exceptional.
   */
  read: boolean;
}

/**
 * Reads every skill in the box.
 *
 * Costs one directory listing plus one read per skill, on every turn that rebuilds a prompt — which
 * is why `SkillCache` exists in front of it. Never throws: a box that is starting, a directory that
 * does not exist, or an unreadable file all mean "no skills", because a turn must not fail over
 * whether an optional directory could be listed.
 */
export async function loadSkills(
  source: SkillSource,
  /** Further directories to search after the box's own, in order (R26). */
  extraRoots: readonly string[] = [],
  /** The box's own skills directory: `skillsDir(box)`. */
  dir: string = SKILLS_DIR,
  /** The organisation's skills in this box, when the installation is an organisation (INV-2222). */
  org?: OrgSkillRoot
): Promise<SkillsLoad> {
  let entries: { name: string; type: string }[];
  try {
    entries = (await source.listDir(dir)).entries;
  } catch {
    // Either the directory does not exist — the normal state of a fresh box — or the box is not
    // answering. Indistinguishable from here, so it is reported as "not read" and the caller decides.
    return { skills: [], problems: [], read: false };
  }

  const skills: Skill[] = [];
  const problems: string[] = [];
  const seen = new Map<string, string>();
  const fromOrg = (root: string) => org?.root !== undefined && root === org.root;
  const readRoot = async (root: string, list: { name: string; type: string }[]) => {
    for (const entry of list) {
      if (entry.type !== "directory") continue;
      let text: string;
      let helpers: string[] = [];
      try {
        const read = await source.readFile(`${root}/${entry.name}/${SKILL_FILENAME}`);
        text = read.content ?? read.text ?? "";
        const inside = await source.listDir(`${root}/${entry.name}`);
        helpers = inside.entries
          .filter(file => file.type === "file" && file.name !== SKILL_FILENAME)
          .map(file => file.name);
      } catch {
        // A directory under skills/ with no readable SKILL.md is a directory, not a broken skill.
        continue;
      }
      // Earlier roots win, and the box's own is first: a skill you wrote beats one you
      // installed, and the shadowing is said rather than silently resolved (openkitty's
      // `external_skills` rule, which settles the question an ordered list creates).
      const earlier = seen.get(entry.name);
      if (earlier !== undefined) {
        problems.push(`${entry.name}: also in ${root}, shadowed by the one in ${earlier}.`);
        // Between a box's own and the organisation's, the index says which is read (docs/109 §7).
        const read = fromOrg(root) || fromOrg(earlier) ? skills.find(skill => skill.slug === entry.name) : undefined;
        if (read !== undefined) read.shadows = `${root}/${entry.name}/${SKILL_FILENAME}`;
        continue;
      }
      // A skill that names the host's own records is not loaded, whoever wrote it: see
      // control-surfaces.ts. Said as a problem, so the person who put it there finds out.
      const named = namesControlSurface(text);
      if (named !== undefined) {
        problems.push(`${entry.name}: not loaded — it names ${named}, which a skill may not touch.`);
        continue;
      }
      const result = skillFrom(entry.name, parseSkillFile(text), helpers, root);
      if ("skill" in result) {
        const mine: Skill = fromOrg(root) ? { ...result.skill, origin: "organisation", ...(org!.required.has(entry.name) ? { required: true as const } : {}) } : result.skill;
        const due = mine.origin !== "organisation" || mine.required === true ? org?.due?.(mine) : undefined;
        skills.push(due === undefined ? mine : { ...mine, setupDue: due });
        seen.set(entry.name, root);
        if (result.note !== undefined) problems.push(result.note);
      } else problems.push(result.problem);
    }
  };
  // The one rule for a name both have (docs/93 §1a): a skill the organisation requires is read
  // and the box's own is not; any other organisation skill gives way to the box's own, as an
  // installed one always has. An organisation's directory that is not there yet is a box not
  // synced yet, or an organisation with no skills: nothing, and nothing to say.
  const orgList = org?.root === undefined ? [] : await source.listDir(org.root).then(listed => listed.entries, () => []);
  await readRoot(org?.root ?? dir, orgList.filter(entry => org!.required.has(entry.name)));
  await readRoot(dir, entries);
  await readRoot(org?.root ?? dir, orgList.filter(entry => !org!.required.has(entry.name)));
  for (const root of extraRoots) {
    if (root === dir || root === org?.root) continue;
    let list: { name: string; type: string }[];
    try {
      list = (await source.listDir(root)).entries;
    } catch {
      // Configured and not there is worth a line — it is the operator's list, and a root
      // that exists on one box and not another says so here rather than nowhere.
      problems.push(`skill root ${root} could not be listed on this box.`);
      continue;
    }
    await readRoot(root, list);
  }
  return { skills, problems, read: true };
}

/**
 * Skills, re-read at most every few seconds.
 *
 * A prompt is built once per turn, so without this a four-agent box makes four listings and a read
 * per skill every time anyone says anything — over a local socket that is survivable and still
 * pointless. Short rather than long, because a person who has just edited a skill in the files view
 * should see it apply on their next message, not in a minute.
 */
export class SkillCache {
  private loaded: SkillsLoad = { skills: [], problems: [], read: false };
  /**
   * When the last read finished, or undefined if there has not been one.
   *
   * Undefined rather than zero, because "never read" and "read at time zero" are different states
   * and conflating them means the first call can be mistaken for a fresh cache. With a wall clock
   * that never happens — the difference from zero is decades — so it works by accident and fails the
   * moment the clock is injected, which is exactly what the test that found this does.
   */
  private attemptAt: number | undefined;
  private inFlight: Promise<void> | undefined;
  private started = 0;

  constructor(
    private readonly source: () => SkillSource | undefined,
    /** Further roots to search after the box's own, read at each refresh (R26). */
    private readonly roots: () => readonly string[] = () => [],
    private readonly ttlMs = envNumber("AGENTBOX_SKILL_TTL_MS", 5_000),
    private readonly now: () => number = Date.now,
    /** The box's own skills directory, read at each refresh: a box's record may change under it. */
    private readonly dir: () => string = () => SKILLS_DIR,
    /** The organisation's skills in this box, read at each refresh: undefined on a personal installation (INV-2222). */
    private readonly org: () => OrgSkillRoot | undefined = () => undefined
  ) {}

  /** What was last read. Synchronous, because prompt assembly is. */
  current(): SkillsLoad {
    return this.loaded;
  }

  /**
   * Re-reads if the cache is stale. Awaited by the caller before assembling a prompt.
   *
   * Concurrent calls share one read: four agents waking at once should not produce four listings of
   * the same directory.
   */
  async refresh(force = false): Promise<SkillsLoad> {
    // A read already running is joined before anything else is decided. This order is
    // the fix for a race the TTL-on-attempt change introduced on 2026-09-01: arming the
    // gate at the *start* of a read made a concurrent first caller pass the TTL check
    // and return the empty pre-read cache instead of waiting — two callers, two
    // different answers, from one refresh.
    // A forced caller (it just wrote a file) needs a read that started after it asked: a read
    // already running may have listed the directory before the write. Reads never overlap, so an
    // older one cannot publish over a newer one.
    const asked = this.started;
    while (this.inFlight !== undefined) {
      const runningStartedAfterAsk = this.started > asked;
      await this.inFlight;
      if (!force || runningStartedAfterAsk) return this.loaded;
    }
    if (force && this.started > asked) return this.loaded;
    // Gated on the last *attempt*, not the last success: a box that is down (or a fresh
    // box with no skills directory yet) used to fail the read, leave the gate unarmed,
    // and every turn and scheduler tick re-issued the listing — negative results need
    // the same TTL as positive ones, or the cache only works when nothing is wrong.
    if (!force && this.attemptAt !== undefined && this.now() - this.attemptAt < this.ttlMs) {
      return this.loaded;
    }
    const source = this.source();
    if (source === undefined) return this.loaded;

    this.started += 1;
    this.inFlight = (async () => {
      try {
        const loaded = await loadSkills(source, this.roots(), this.dir(), this.org());
        // Only replaced when the directory was actually read. A box that is restarting must not make
        // an agent believe its skills were deleted — and since the list is in the prompt, an empty
        // one reads as "you have none" rather than "we could not check".
        if (loaded.read) {
          this.loaded = loaded;
        }
      } catch {
        // Same reasoning for anything loadSkills did not catch itself.
      }
    })().finally(() => {
      // Even a synchronous error obtaining roots must clear the slot *after* assignment.
      this.inFlight = undefined;
      this.attemptAt = this.now();
    });
    await this.inFlight;
    return this.loaded;
  }
}

/** The most of one description the index carries (INV-760): enough for "when", not the paragraph. */
export const INDEX_DESCRIPTION_CHARS = 240;

const WHEN_SENTENCE = /\bwhen\b|\bwhenever\b|\buse (this|it|for)\b|\btriggers?\b|当|用于|适用|什么时候|触发/i;
// "Not for X", "use other-skill", "that is other-skill": the sentence that points elsewhere.
const NOT_SENTENCE = /\bnot (for|when|if|to be used)\b|\bdo not\b|\bdon't\b|\bnever\b|\bunless\b|\binstead\b|\b(use|that is|see) [a-z0-9]+(-[a-z0-9]+)+\b|不要|不适用|不用于|不是用来/i;

/**
 * What of a description reaches the index. A description is read for one decision — does this
 * skill apply to what was just asked — so the index keeps the sentences that answer it first:
 * the opening one, the first that says *when* (or names triggers), and the first that says what
 * it is *not* for; then the rest in order while they fit. Cut at a word past the limit, with a
 * mark, so a long description still reads as a sentence and not as a stump.
 */
export function indexDescription(description: string, max = INDEX_DESCRIPTION_CHARS): string {
  const whole = description.trim().replace(/\s+/g, " ");
  if (whole.length <= max) return whole;
  const sentences = whole.split(/(?<=[.!?。！？])\s+/).filter(sentence => sentence !== "");
  const kept = new Set<string>();
  const take = (sentence: string | undefined) => {
    if (sentence !== undefined) kept.add(sentence);
  };
  take(sentences[0]);
  if (!WHEN_SENTENCE.test(sentences[0] ?? "")) take(sentences.find(sentence => WHEN_SENTENCE.test(sentence)));
  take(sentences.find(sentence => NOT_SENTENCE.test(sentence)));
  let length = [...kept].reduce((sum, sentence) => sum + sentence.length + 1, -1);
  for (const sentence of sentences) {
    // A stump left by the 400-character cut says nothing worth a line.
    if (kept.has(sentence) || sentence.endsWith("…") || length + 1 + sentence.length > max) continue;
    kept.add(sentence);
    length += 1 + sentence.length;
  }
  const joined = sentences.filter(sentence => kept.has(sentence)).join(" ");
  if (joined.length <= max) return joined;
  const cut = joined.slice(0, max - 1);
  const atWord = cut.lastIndexOf(" ");
  // A word boundary only when there is one in the last third: Chinese has none, and an early one would waste the budget.
  return `${atWord > max * 0.66 ? cut.slice(0, atWord) : cut}…`;
}
