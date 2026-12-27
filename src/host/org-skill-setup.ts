import { controlText, appendOrg } from "./org-db.ts";
/**
 * What a skill asks of a box before it works (INV-2222, docs/109 §5, docs/93 §2a): a tool to
 * install, and a sign-in only the member can do. An organisation's required skills, and every skill
 * of the box's own — written here, brought by a template, a hub package (INV-2746).
 *
 * A skill says both in its frontmatter (`SkillSetup`): a line that does it and a line that exits 0
 * once it is done. This module is the host's half.
 *
 * - **Where the lines run.** In the skill's own directory in the box, with `LUMENBOX_WORK` set to
 *   the box's work directory — `/home/box/work` on the image, the box's own on a host box — and
 *   `LUMENBOX_TOOLS` to the tools directory in it (`toolsDir`), so one skill names a kept place on
 *   every kind of box.
 * - **Where a tool goes (INV-2745).** Its program in `$LUMENBOX_TOOLS/bin/<name>`; its sign-in and
 *   settings in `$LUMENBOX_TOOLS/state/<slug>`, made before every line runs, or `~/.config` for a
 *   tool that follows XDG; a wrapper `scripts/<name>` in the skill sets the tool's config-directory
 *   variable to that state directory and execs the program. `fixtures/org-skill-hello` is the example.
 * - **What is kept.** A box's work volume and its `.config` volume survive an image update
 *   (`src/box/docker.ts`, `src/control/kube-box.ts`, docs/12 §1); nothing else does, and a host
 *   box has only its work directory. `setupWarnings` reads an install for the ways it would land
 *   elsewhere — a system package manager, `sudo`, an absolute path outside the two, a tool's state
 *   in a `~/.<name>` — and says so to the Admin at publish. `npm -g` and `uv tool install` land on
 *   the work volume (the image points them there, INV-2732). A warning, never a refusal: a line of
 *   shell cannot be read for certain.
 * - **Nothing runs before the box's person agrees** (decided 2026-11-28). A personal box holds its
 *   member's own sign-ins, and an Admin cannot enter it; a required skill whose lines ran there by
 *   themselves would be an Admin's code running over everybody's credentials. So, per box and per
 *   skill, the host keeps a consent for one *digest of the lines* (`linesDigest`): a new version
 *   whose lines changed needs a new yes, one that changed only its text does not. Who may give it:
 *   for a personal box its owner; for any other box an Admin who may enter it (`mayConsent`). How:
 *   the person's own message "agree <slug>" or "decline <slug>" (同意 / 拒绝) — authenticated, not
 *   synthetic, not a routine's, so neither an agent nor a cue can say it for them — or the buttons
 *   on their Settings → Mine. Each yes and each no is a ledger line (who, box, skill, version,
 *   digest), and `audit export` carries the box's. A box's own skill asks no consent: the box's
 *   person or their agent put it there, so the host runs its check lines as they are; its install
 *   is the agent's to run, as an organisation skill's is.
 * - **A hand-over does not end a yes** (decided 2026-12-05, INV-2755). The answer is the box's; the hand-over is a
 *   boundary in the record (`handedOver`): Settings → Mine shows an earlier answer as the previous holder's, who and
 *   when, and the new holder withdraws it there or with "decline <slug>".
 * - **Asking, once per version.** Before a yes, the box's skills index says what the skill would run
 *   (install, check, sign-in lines), who published it and which version, and how to answer; and that
 *   nothing of it runs until then. Once a turn a person opened has carried that, it is not asked
 *   again for those lines: the person can come back to it in their settings. A no is remembered.
 * - **Knowing what is owed, after a yes.** After a box is synced, and right after a yes, each
 *   agreed skill's check lines are run there (`check`) — every time, whether or not the agent was
 *   told before. Never before a yes, never for other lines.
 * - **Telling the agent, once per failure** (INV-2744). A box is rebuilt over the same id and
 *   volumes, and a tool that was installed can be gone. So what is said is kept per *failure
 *   episode*: one opens when a skill's check (installed, or signed in) fails after it passed, or
 *   fails at the first check of those lines in this box; it is over when every check passes. What
 *   is owed rides in the skills index of the box's agents (`due`) until a turn a person opened has
 *   carried it; then that episode is written down as told and not said again. While a told episode
 *   is still failing, every turn that ends in the box looks again, so the agent's install is seen to
 *   pass before a rebuild takes it away. A check that passes
 *   again is written down too (a `passed` line), so its next failure is said again, once — after a
 *   restart as well. A box that cannot be reached answers nothing: no episode opens or closes.
 *   A `told` line written before episodes existed reads as a closed one. The skill is still listed,
 *   and its SKILL.md still says how to sign in. An install is run by the agent; a sign-in is
 *   offered, and the password is the person's (docs/15).
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, posix } from "node:path";
import { messagePerson } from "../agents/admitted-message.ts";
import { appendLineDurably, type LedgerKind } from "./jsonl.ts";
import type { SkillFiles } from "./org-skills.ts";
import { NOT_PERMITTED_EXIT, owedSentence } from "./skill-setup-due.ts";
import { parseSkillFile, SKILL_FILENAME, type Skill, type SkillSetup, skillSetupFrom } from "./skills.ts";

export const LEDGER_KIND: LedgerKind = "record";
export const ORG_SKILL_SETUP_LEDGER = "org-skill-setup.jsonl";

/** The variable a set-up line reads the box's work directory from. */
export const WORK_VARIABLE = "LUMENBOX_WORK";
/** The variable a set-up line reads the box's tools directory from: `bin` and `state/<slug>` (`toolsDir`). */
export const TOOLS_VARIABLE = "LUMENBOX_TOOLS";

const OUTSIDE: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /(^|[\s;&|(])sudo\s/m, why: "uses sudo" },
  { pattern: /\b(apt-get|apt|dpkg|yum|dnf|apk|snap)\s+(-\S+\s+)*(install|add|-i)\b/, why: "installs with the system's package manager" },
  { pattern: /\bpip3?\s+install\b(?![^\n]*(--target|--prefix|-t\s))/, why: "installs with pip and names no --target" },
  { pattern: /(^|[\s"'=:])(\/usr|\/opt|\/etc|\/var|\/root|\/bin|\/sbin)\//m, why: "writes under a system directory" },
  { pattern: /(~|\$HOME|\$\{HOME\}|\/home\/box)\/(?!work(\/|\b)|\.config(\/|\b))[A-Za-z0-9._-]/, why: "keeps something in the home directory outside the work volume and .config, as a tool's sign-in in ~/.<name> would be" },
];

/**
 * What an Admin is told before a skill that declares an install is published: each way its
 * install, or the place its checks look, appears to be outside what a box keeps. The install line
 * is read, and the skill's own file when the line runs one.
 */
export function setupWarnings(files: SkillFiles): string[] {
  const meta = parseSkillFile(files[SKILL_FILENAME] ?? "").meta;
  const setup = skillSetupFrom("", meta);
  const read: [string, string][] = [];
  if (!("problem" in setup) && setup.setup !== undefined) {
    const { install, signIn } = setup.setup;
    if (install !== undefined) {
      read.push(["install:", install.run], ["installed:", install.check]);
      const script = Object.keys(files).find(path => path !== SKILL_FILENAME && install.run.includes(path));
      if (script !== undefined) read.push([script, files[script]!]);
    }
    if (signIn !== undefined) read.push(["signed_in:", signIn.check]);
  }
  // A listener can declare no install. Its lines are still where a rebuild loses a program.
  for (const key of ["on_boot", "daemon"]) {
    const line = meta[key]?.trim();
    if (line !== undefined && line !== "") read.push([`${key}:`, line]);
  }
  const warnings: string[] = [];
  for (const [where, text] of read) {
    for (const { pattern, why } of OUTSIDE) {
      if (pattern.test(text)) {
        warnings.push(
          `${where} ${why}. Only the work volume ($${WORK_VARIABLE}) and ~/.config survive an image update; what is put anywhere else is gone at the next one. ` +
            `A program goes in $${TOOLS_VARIABLE}/bin, its state in $${TOOLS_VARIABLE}/state/<slug> through its config-directory variable.`
        );
      }
    }
  }
  return [...new Set(warnings)];
}

/** Just enough of a box to run a check line. */
export interface SetupBox {
  exec(command: string, options?: { cwd?: string; timeoutMs?: number; actor?: string }): Promise<{ exit_code: number }>;
}

/** One digest for what a skill's set-up would run: what a consent is a consent to. */
export function linesDigest(setup: SkillSetup): string {
  const lines = [setup.install?.run ?? "", setup.install?.check ?? "", setup.signIn?.name ?? "", setup.signIn?.start ?? "", setup.signIn?.check ?? ""];
  return createHash("sha256").update(JSON.stringify(lines)).digest("hex").slice(0, 16);
}

/** A skill as the box would run it: its lines, and who published which version. */
export interface DeclaredSetup {
  slug: string;
  setup?: SkillSetup;
  version?: number;
  /** Who published that version, by name. */
  publishedBy?: string;
  /**
   * The box's own skill (INV-2746) — written here, a template's, a hub package's — not the organisation's: the box's
   * person or their agent put it there, so its check lines run with no consent; `root` is the directory its skill's
   * directory is in. Its install is still the agent's to run.
   */
  own?: { root: string };
}

/** A person's message as the host admitted it: enough to tell whether it is their own answer. */
export interface AnswerMessage {
  fromId: string;
  text: string;
  principalId?: string;
  personId?: string;
  synthetic?: boolean;
  origin?: string;
  toolScope?: readonly unknown[];
}

export interface OrgSkillSetupDeps {
  client: (boxId: string) => SetupBox | undefined;
  /** The box's work directory, where the organisation's skills are in it, and its tools directory. */
  place: (boxId: string) => SetupPlace;
  /** Whether the last thing said to this agent in this conversation was said by a person: only then has anybody been told. */
  personOpened: (agentId: string, conversation: string | undefined) => boolean;
  boxOf: (agentId: string) => string | undefined;
  /** Whether this person may agree for this box: its owner for a personal box, else an Admin who may enter it. */
  mayConsent: (boxId: string, principalId: string) => boolean;
  /** After a yes: the box's skills are read again, so the turn that said yes is told what is now owed. */
  consented?: (boxId: string) => Promise<void>;
  log: (line: string) => void;
  now?: () => Date;
}

/** What the checks found, one state each (`skill-setup-due.ts`): `permission` is a `signed_in:` that exited 77. */
interface Owed { install: boolean; signIn: boolean; permission: boolean }

type CheckName = keyof Owed;

/**
 * A run of failed checks of one skill's lines in one box: numbered from 1, said to the agent at
 * most once. `failing` is which of its checks fail now; empty, the episode is over.
 */
interface Episode { number: number; failing: CheckName[]; told: boolean }

/**
 * One line of the ledger. `told` (also a line with no `kind`, as written before consents existed),
 * `asked`, `consent`, `passed`. `told` names its failure episode and the checks that failed;
 * `passed`, the checks of that episode that pass now. A `told` without an episode was written
 * before episodes existed and reads as one already over.
 */
interface SetupLine {
  kind?: "told" | "asked" | "consent" | "passed" | "handed-over";
  episode?: number;
  checks?: CheckName[];
  at: string;
  box: string;
  slug: string;
  digest?: string;
  version?: number;
  agreed?: boolean;
  by?: string;
  via?: "chat" | "page";
  agent?: string;
  /** A `handed-over` line (INV-2755): when the box changed hands, from whom to whom. Its `slug` is empty. */
  handedAt?: string;
  from?: string;
  to?: string;
}

export type ConsentState = "agreed" | "declined" | "waiting";

/** Who gave the answer that stands, when, and whether that was before the box was last handed over: then it was the previous holder's. */
export interface AnswerGiven { by: string; at: string; beforeHandOver: boolean }

/** Where a box's set-up lines run and what they are told: `work`, `root` (the organisation's skills), `tools` (`toolsDir`). */
export interface SetupPlace { work: string; root: string; tools: string }

/** A set-up line as it is run: in the skill's directory, with the work and tools directories named and the skill's state directory made. */
export function setupLine(line: string, place: SetupPlace, slug: string): string {
  // Exported first, not prefixed: a prefix is not yet set when the shell expands the line's own "$LUMENBOX_WORK".
  return `cd '${place.root}/${slug}' && export ${WORK_VARIABLE}='${place.work}' ${TOOLS_VARIABLE}='${place.tools}' && mkdir -p "$${TOOLS_VARIABLE}/state/${slug}" && ${line}`;
}

const ANSWER = /^\s*(agree|yes|同意|decline|no|拒绝|不同意)\s+([a-z0-9][a-z0-9._-]*)\s*[.!。！]?\s*$/i;

export class OrgSkillSetup {
  /** box → slug → what its checks said was not done. Absent: not checked, so nothing is claimed. */
  private readonly owed = new Map<string, Map<string, Owed>>();
  /** `box/slug/digest` → its latest failure episode: its number, whether its checks still fail, whether a turn a person opened carried it. */
  private readonly episodes = new Map<string, Episode>();
  /** `box/slug/digest` of what has been asked in a turn a person opened. */
  private readonly asked = new Set<string>();
  /** `box/slug` → the last yes or no, with the digest it was for. */
  private readonly answers = new Map<string, SetupLine>();
  /** box → what the index carried since the last turn ended there: `asked` or `told` (with its episode), by slug and digest. */
  private readonly carried = new Map<string, Map<string, { kind: "asked" | "told"; digest: string; episode?: number }>>();
  /** box → the required skills last checked there, so an answer knows the lines it agrees to. */
  private readonly declared = new Map<string, readonly DeclaredSetup[]>();
  /** box → the latest hand-over noted (`handedOver`): its time, from whom, to whom. */
  private readonly handOvers = new Map<string, { at: string; from: string; to: string }>();
  /** box → the look after a turn that is running there (`lookAgain`). */
  private readonly looking = new Map<string, Promise<void>>();
  private readonly lines: SetupLine[] = [];

  constructor(private readonly path: string | undefined, private readonly deps: OrgSkillSetupDeps) {
    if (path === undefined) return;
    const stored = controlText(path);
    if (stored === undefined && !existsSync(path)) return;
    for (const raw of (stored ?? readFileSync(path, "utf8")).split("\n")) {
      try {
        const line = JSON.parse(raw) as SetupLine;
        if (typeof line.box === "string" && typeof line.slug === "string") this.remember(line);
      } catch { /* an empty or torn line */ }
    }
  }

  private remember(line: SetupLine): void {
    this.lines.push(line);
    const key = `${line.box}/${line.slug}/${line.digest ?? ""}`;
    if (line.kind === "consent") this.answers.set(`${line.box}/${line.slug}`, line);
    else if (line.kind === "handed-over") {
      if (line.handedAt !== undefined && line.handedAt > (this.handOvers.get(line.box)?.at ?? "")) this.handOvers.set(line.box, { at: line.handedAt, from: line.from ?? "", to: line.to ?? "" });
    } else if (line.kind === "asked") this.asked.add(key);
    else if (line.kind === "passed") {
      const episode = this.episodes.get(key);
      if (episode !== undefined && episode.number === line.episode) episode.failing = episode.failing.filter(check => !(line.checks ?? []).includes(check));
    } else {
      // A told line: its episode, failing until a passed line says otherwise; with none (written before episodes), one already over.
      const episode = typeof line.episode === "number" ? line.episode : 0;
      const failing: CheckName[] = episode === 0 ? [] : line.checks ?? ["install", "signIn"];
      this.episodes.set(key, { number: Math.max(episode, this.episodes.get(key)?.number ?? 0), failing, told: true });
    }
  }

  /**
   * What one check of an agreed skill found. A check failing that passed at the last look (or was
   * never looked at in this episode) opens a new episode; a check passing that failed leaves it,
   * and when none fails the episode is over.
   */
  private checked(key: string, failing: CheckName[], line: Pick<SetupLine, "box" | "slug" | "digest">): void {
    const episode = this.episodes.get(key);
    if (failing.some(check => !(episode?.failing ?? []).includes(check))) {
      this.episodes.set(key, { number: (episode?.number ?? 0) + 1, failing, told: false });
      return;
    }
    if (episode === undefined) return;
    const passed = episode.failing.filter(check => !failing.includes(check));
    if (passed.length === 0) return;
    episode.failing = failing;
    // Only a told episode is on the ledger, so only its checks that now pass are written: an untold one is simply forgotten.
    if (episode.told) this.write({ kind: "passed", at: this.stamp(), ...line, episode: episode.number, checks: passed });
  }

  /** The open failure episode of these lines in this box that no turn a person opened has carried yet. */
  private untold(key: string): Episode | undefined {
    const episode = this.episodes.get(key);
    return episode !== undefined && episode.failing.length > 0 && !episode.told ? episode : undefined;
  }

  private write(line: SetupLine): void {
    this.remember(line);
    if (this.path !== undefined) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      if (!appendOrg(this.path, JSON.stringify(line))) appendLineDurably(this.path, JSON.stringify(line));
    }
  }

  private stamp(): string {
    return (this.deps.now?.() ?? new Date()).toISOString();
  }

  /** Where this box's person stands on these lines. */
  consent(boxId: string, slug: string, digest: string): ConsentState {
    const answer = this.answers.get(`${boxId}/${slug}`);
    if (answer === undefined || answer.digest !== digest) return "waiting";
    return answer.agreed === true ? "agreed" : "declined";
  }

  /** Who gave the answer standing on these lines in this box, when, and whether before the box's last hand-over; none while waiting. */
  answerGiven(boxId: string, slug: string, digest: string): AnswerGiven | undefined {
    const answer = this.answers.get(`${boxId}/${slug}`);
    if (answer === undefined || answer.digest !== digest) return undefined;
    const handed = this.handOvers.get(boxId)?.at;
    return { by: answer.by ?? "", at: answer.at, beforeHandOver: handed !== undefined && answer.at <= handed };
  }

  /**
   * The box changed hands (INV-2755, docs/111 §2.3). An answer does not lapse: it is the box's, and the new holder may
   * withdraw it. What changes is the record: one `handed-over` line, once per hand-over, from which every earlier answer
   * reads as the previous holder's. Returns the answers that stand from before it, for the hand-over's ledger line.
   */
  handedOver(boxId: string, hand: { at: string; from: string; to: string }): { slug: string; agreed: boolean; by: string; at: string }[] {
    if (this.handOvers.get(boxId)?.at !== hand.at) {
      this.write({ kind: "handed-over", at: this.stamp(), box: boxId, slug: "", handedAt: hand.at, from: hand.from, to: hand.to });
    }
    return [...this.answers.values()].filter(line => line.box === boxId && line.at <= hand.at)
      .map(line => ({ slug: line.slug, agreed: line.agreed === true, by: line.by ?? "", at: line.at }));
  }

  /** What each required skill would run in this box, where this box's person stands on it, and who gave that answer when. */
  forBox(boxId: string): { slug: string; version?: number; publishedBy?: string; digest: string; lines: string[]; state: ConsentState; answer?: AnswerGiven }[] {
    return (this.declared.get(boxId) ?? []).flatMap(skill => {
      if (skill.setup === undefined || skill.own !== undefined) return [];
      const digest = linesDigest(skill.setup);
      const lines = [
        ...(skill.setup.install !== undefined ? [`install: ${skill.setup.install.run}`, `installed: ${skill.setup.install.check}`] : []),
        ...(skill.setup.signIn !== undefined ? [`sign_in: ${skill.setup.signIn.name}`, `sign_in_start: ${skill.setup.signIn.start}`, `signed_in: ${skill.setup.signIn.check}`] : []),
      ];
      const { slug, version, publishedBy } = skill, answer = this.answerGiven(boxId, slug, digest);
      return [{ slug, ...(version !== undefined ? { version } : {}), ...(publishedBy !== undefined ? { publishedBy } : {}), digest, lines, state: this.consent(boxId, slug, digest), ...(answer !== undefined ? { answer } : {}) }];
    });
  }

  /** Every yes and no, oldest first: the audit, and the Admin's list of who declined. */
  consents(): readonly SetupLine[] {
    return this.lines.filter(line => line.kind === "consent");
  }

  /**
   * Records a yes or a no from `principalId` for this box, for the lines it would run now. Refused
   * (false) when that person may not agree for the box or the box has no such required skill.
   */
  async answer(boxId: string, slug: string, agreed: boolean, principalId: string, via: "chat" | "page"): Promise<boolean> {
    const skill = this.declared.get(boxId)?.find(entry => entry.slug === slug && entry.own === undefined);
    if (skill?.setup === undefined || !this.deps.mayConsent(boxId, principalId)) return false;
    const digest = linesDigest(skill.setup);
    this.write({ kind: "consent", at: this.stamp(), box: boxId, slug, digest, ...(skill.version !== undefined ? { version: skill.version } : {}), agreed, by: principalId, via });
    this.deps.log(`organisation skills: ${principalId} ${agreed ? "agreed to" : "declined"} ${slug} (lines ${digest}) in ${boxId}, by ${via}`);
    if (agreed) {
      await this.check(boxId, this.declared.get(boxId) ?? []);
      await this.deps.consented?.(boxId);
    }
    return true;
  }

  /**
   * A turn is starting: when it was opened by a person's own message saying "agree <slug>" or
   * "decline <slug>", that is their answer for this box. Never a synthetic message, a routine's,
   * or an agent's; never anybody but the box's owner (or, for a shared box, an Admin in it).
   */
  async noteInbound(agentId: string, inbound: readonly AnswerMessage[]): Promise<void> {
    const boxId = this.deps.boxOf(agentId);
    if (boxId === undefined) return;
    for (const message of inbound) {
      if (message.fromId !== "user" || message.synthetic === true || message.origin !== undefined || message.toolScope !== undefined || messagePerson(message) === undefined) continue;
      const said = ANSWER.exec(message.text);
      if (said === null) continue;
      const agreed = /^(agree|yes|同意)$/i.test(said[1]!);
      await this.answer(boxId, said[2]!.toLowerCase(), agreed, messagePerson(message)!, "chat");
    }
  }

  /**
   * Runs the check lines of each skill: a required one the box's person agreed to, and every one of
   * the box's own (INV-2746), told or not — a tool that was there can be gone after a rebuild. Never
   * anything else. Never throws. A check the box did not answer counts for nothing.
   */
  async check(boxId: string, skills: readonly DeclaredSetup[]): Promise<void> {
    this.declared.set(boxId, skills);
    const client = this.deps.client(boxId);
    const owed = new Map<string, Owed>();
    if (client !== undefined) {
      const place = this.deps.place(boxId);
      const exit = (line: string, slug: string, own: DeclaredSetup["own"]) =>
        client.exec(setupLine(line, own === undefined ? place : { ...place, root: own.root }, slug), { timeoutMs: 20_000, actor: "host:org-skills" }).then(result => result.exit_code, () => undefined);
      for (const { slug, setup, own } of skills) {
        if (setup === undefined) continue;
        const digest = linesDigest(setup);
        if (own === undefined && this.consent(boxId, slug, digest) !== "agreed") continue;
        const installed = setup.install === undefined ? 0 : await exit(setup.install.check, slug, own);
        const signedIn = setup.signIn === undefined ? 0 : await exit(setup.signIn.check, slug, own);
        if (installed === undefined || signedIn === undefined) continue;
        const found: Owed = { install: installed !== 0, signIn: signedIn !== 0 && signedIn !== NOT_PERMITTED_EXIT, permission: signedIn === NOT_PERMITTED_EXIT };
        const failing = (Object.keys(found) as CheckName[]).filter(check => found[check]);
        this.checked(`${boxId}/${slug}/${digest}`, failing, { box: boxId, slug, digest });
        if (failing.length > 0) owed.set(slug, found);
      }
    }
    this.owed.set(boxId, owed);
  }

  /**
   * What the index says of this skill in this box: for a required one, the question while nobody has
   * answered and what is owed after a yes; for the box's own (not `origin: "organisation"`), what is
   * owed; else nothing.
   */
  due(boxId: string, skill: Pick<Skill, "slug" | "setup" | "origin" | "path">): string | undefined {
    if (skill.setup === undefined) return undefined;
    const digest = linesDigest(skill.setup);
    const own = skill.origin !== "organisation";
    const state = own ? "agreed" : this.consent(boxId, skill.slug, digest);
    const place = own ? { ...this.deps.place(boxId), root: posix.dirname(posix.dirname(skill.path)) } : this.deps.place(boxId);
    const carry = (kind: "asked" | "told", episode?: number) => {
      this.carried.set(boxId, (this.carried.get(boxId) ?? new Map()).set(skill.slug, { kind, digest, ...(episode !== undefined ? { episode } : {}) }));
    };
    if (state === "declined") return undefined;
    if (state === "waiting") {
      if (this.asked.has(`${boxId}/${skill.slug}/${digest}`)) return undefined;
      const declared = this.declared.get(boxId)?.find(entry => entry.slug === skill.slug);
      const lines = [
        ...(skill.setup.install !== undefined ? [`install \`${skill.setup.install.run}\``, `check \`${skill.setup.install.check}\``] : []),
        ...(skill.setup.signIn !== undefined ? [`${skill.setup.signIn.name} sign-in \`${skill.setup.signIn.start}\``, `sign-in check \`${skill.setup.signIn.check}\``] : []),
      ];
      carry("asked");
      return `nothing of it runs here until the person agrees. Show them exactly what it would run, in its directory: ${lines.join("; ")}` +
        `${declared?.version !== undefined ? ` — version ${declared.version}` : ""}${declared?.publishedBy !== undefined ? `, published by ${declared.publishedBy}` : ""}. ` +
        `Ask once; they answer by writing \`agree ${skill.slug}\` or \`decline ${skill.slug}\`, or in Settings → Mine. Do not run these lines, or any its SKILL.md names, before they agree.`;
    }
    const owed = this.owed.get(boxId)?.get(skill.slug);
    const episode = this.untold(`${boxId}/${skill.slug}/${digest}`);
    if (owed === undefined || episode === undefined) return undefined;
    const { install, signIn } = skill.setup;
    const said = owedSentence(owed, {
      ...(install !== undefined ? { install: { run: setupLine(install.run, place, skill.slug), check: install.check } } : {}),
      ...(signIn !== undefined ? { signIn: { ...signIn, start: setupLine(signIn.start, place, skill.slug) } } : {}),
    });
    if (said === undefined) return undefined;
    carry("told", episode.number);
    return `${own ? "" : "the person agreed; "}${said}.`;
  }

  /**
   * A turn ended. When a person opened it and the index of its box carried a question or what is
   * owed, that has now been said: written down, and not said again for those lines (what is owed:
   * not again in that failure episode). Then, while something told in that box is still owed, its
   * checks are run again (`lookAgain`). Resolves when that look is done; never rejects.
   */
  noteTurn(event: { type: string; agentId?: string; conversation?: string }): Promise<void> {
    if (event.type !== "turn_finished" || event.agentId === undefined) return Promise.resolve();
    const boxId = this.deps.boxOf(event.agentId);
    if (boxId === undefined) return Promise.resolve();
    // A turn that carried what is owed may have done it, a timed run's included (INV-2746): looked at, so the line goes once it passes.
    const carriedOwed = [...(this.carried.get(boxId)?.values() ?? [])].some(entry => entry.kind === "told");
    this.noteCarried(boxId, event.agentId, event.conversation);
    return this.lookAgain(boxId, carriedOwed);
  }

  /**
   * The agent was told and may have done it: without a look, a pass is never seen, and a rebuild
   * that takes the tool away reads as the same failure, so it is never said again. Only while an
   * episode told in this box is still failing, or the turn that ended carried what is owed (a timed
   * run's too: it may have installed it), and one look at a time.
   */
  private lookAgain(boxId: string, carriedOwed: boolean): Promise<void> {
    const running = this.looking.get(boxId);
    if (running !== undefined) return running;
    const open = [...this.episodes].some(([key, episode]) => key.startsWith(`${boxId}/`) && episode.told && episode.failing.length > 0);
    if (!open && !carriedOwed) return Promise.resolve();
    const look = this.check(boxId, this.declared.get(boxId) ?? []).finally(() => this.looking.delete(boxId));
    this.looking.set(boxId, look);
    return look;
  }

  private noteCarried(boxId: string, agentId: string, conversation: string | undefined): void {
    const carried = this.carried.get(boxId);
    if (carried === undefined || carried.size === 0 || !this.deps.personOpened(agentId, conversation)) return;
    this.carried.delete(boxId);
    for (const [slug, { kind, digest, episode }] of carried) {
      const key = `${boxId}/${slug}/${digest}`;
      if (kind === "asked" ? this.asked.has(key) : this.untold(key)?.number !== episode) continue;
      // A question carried after a yes arrived in the same turn is moot: only what is still waiting is marked asked.
      if (kind === "asked" && this.consent(boxId, slug, digest) !== "waiting") continue;
      const checks = kind === "told" ? { episode, checks: this.untold(key)!.failing } : {};
      this.write({ kind, at: this.stamp(), box: boxId, slug, digest, ...checks, agent: agentId });
      if (kind === "told") this.owed.get(boxId)?.delete(slug);
      this.deps.log(`organisation skills: ${agentId} ${kind === "asked" ? "asked for agreement to" : "was told what is owed of"} ${slug} in ${boxId}`);
    }
  }
}
