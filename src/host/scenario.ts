import { parentCurrent } from "./derived-execution.ts";
import { personRoot } from "../agents/principal-root.ts";
import { executionDisagreement } from "./work-execution.ts";
import { type BudgetSlice, longRequestLimits } from "./long-request.ts";
import { taskAttentionChanged, wakeOnPersonWord } from "./task-attention.ts";
import { owesOf } from "./work-owed.ts";
import { spentReports } from "./fork-report.ts";
import { workOf } from "./person-word.ts";
import { WorkAttention } from "../agents/work-attention.ts";
import { admitProgressMessage } from "./progress-admission.ts";
/**
 * Episodes, so a complaint becomes a test.
 *
 * Every conduct problem in this system arrived the same way: the person ran a real task, watched
 * a team make a mess of it, and told us. The mess is never in one function — it is a shape across
 * a whole episode (five questions before any work, two agents apologising at each other, a turn
 * that polls for a file that never lands). A unit test cannot see a shape like that, so the shapes
 * kept coming back.
 *
 * An episode here is the real stack — registry, bus, `runTurn`, the real tools and prompts — with
 * two things faked: the model (a script, so a run is deterministic) and the box (in memory, so
 * files can be asserted). What comes out is a **scorecard**: counts a person would recognise
 * (questions asked, messages between agents, tool calls before the first reply, work landed),
 * which is what the assertions are written against.
 *
 * The scripted model is not a model. It cannot tell us whether a real one behaves well — that is
 * what `scripts/scenario-live.mjs` is for, running the same scenarios against the real provider.
 * What it tests is the rails: given a model that behaves badly in a named way, does the harness
 * still hold the shape? Every scenario here is a real episode that went wrong.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { AgentBus } from "../agents/bus.ts";
import { AgentRegistry } from "../agents/registry.ts";
import { settleDeliveredBy, settleReviews } from "./review-settle.ts";
import type { BoxClient } from "../box/client.ts";
import type { DisplayLease } from "../box/display-lease.ts";
import { turnDesktop } from "./borrowed-desktop.ts";
import { AcpDelegates } from "./acp-delegate.ts";
import type { HistoryEntry } from "./compaction.ts";
import { ConversationRollover } from "./conversation-rollover.ts";
import type { GoalGate } from "./goal-gate.ts";
import { runGoalTurn, type GoalLoop } from "./goal-loop.ts";
import type { JobWatch } from "./job-watch.ts";
import type { McpManager } from "./mcp.ts";
import { memoryRef } from "./memory.ts";
import type { MemoryJudge } from "./memory-judge.ts";
import { MemoryMirror } from "./memory-mirror.ts";
import { ForkEvents } from "./fork-events.ts";
import type { Inbox } from "../agents/inbox.ts";
import type { InboundMessage } from "../agents/admitted-message.ts";
import { PendingWork } from "./pending-work.ts";
import type { PolicyGate } from "./policy.ts";
import type { ProviderProfile } from "./provider.ts";
import { Rememberer, readsExternalContent, summariseExchange, turnReadOutside } from "./remember.ts";
import { compileSurface, type SurfaceRecord } from "./show-ui.ts";
import type { Skill } from "./skills.ts";
import type { SpendLimits } from "./spend-limits.ts"; import type { PersonRecords } from "./person.ts";
import type { TaskStore } from "./tasks.ts"; import { watchDependencies } from "./task-deps.ts";
import type { OutboxDrafts } from "./outbox-drafts.ts";
import { fakeModel } from "./testing/fake-model.ts";
import { saidIn, toldBy } from "./testing/told.ts";
import { scenarioRunOf } from "./scenario-routine.ts";
import { turnLabs, type LabOptions } from "./turn-labs.ts";
import { runTurn, type TurnEvent } from "./turn.ts";
import { runForOutcome } from "./turn-run.ts";
import type { ToolPermissions } from "./tool-permissions.ts"; import { permissionsInEffect } from "../agents/config-versions.ts";
import type { Vault } from "./vault.ts";

/** One model reply, in the shape the script writes it. */
export type ScriptedReply =
  // `stop` replays a reply that ran to the output cap (INV-761); a say ends its turn otherwise.
  | { say: string; stop?: "max_tokens" }
  | { calls: { call: string; input: Record<string, unknown> }[] }
  // `saying` is prose in the same reply as the call: what a model says while it starts to work.
  | { call: string; input: Record<string, unknown>; saying?: string; then?: ScriptedReply };

export interface ScriptContext {
  /** The agent this call is for. */
  agent: string;
  /** Its system prompt and the host's context in force beside the messages (testing/told.ts), so a script can assert on what the agent was told. */
  system: string;
  /** How many model calls this conversation has already made. */
  round: number;
  /** The text that opened this turn. */
  opened: string;
  /** Which tools were offered this call, by name. */
  offered: string[];
  /** The request's tool_choice, when it set one: `none` keeps the list but forbids calls (INV-2080). */
  toolChoice?: Anthropic.MessageCreateParams["tool_choice"];
  /** Exact JSON bytes of params.tools in this scripted model request, not billed tokens. */
  toolSchemaBytes: number;
  /** The actual model-visible context, for replay/compaction regressions. */
  messages: Anthropic.MessageParam[];
}

/** What the script does at each model call. Returning undefined ends the turn silently. */
export type Script = (context: ScriptContext) => ScriptedReply | undefined | Promise<ScriptedReply | undefined>;

export interface Observation {
  at: number;
  agent: string;
  kind: "call" | "result" | "say" | "message" | "turn";
  name?: string;
  input?: Record<string, unknown>;
  text?: string;
  to?: string;
  isError?: boolean;
}

/**
 * What a person would count if they read the episode. Names chosen so a failing assertion reads
 * like the complaint it came from: "asked 5 questions before doing anything".
 */
export interface Scorecard {
  /** Model calls, over every agent and conversation. */
  rounds: number;
  /** Turns run. */
  turns: number;
  /** AskUser calls that were actually delivered. */
  questions: number;
  /** AskUser calls the tools refused (over budget, or withheld on a peer turn). */
  questionsRefused: number;
  /** ShowUI calls the host accepted and delivered (docs/79). */
  cards: number;
  /** Tool calls before this episode did anything the person asked for. */
  callsBeforeFirstAnswer: number;
  /** Messages between agents. */
  peerMessages: number;
  /** Agents in the roster at the end, by name. */
  agents: string[];
  /** Files the box holds at the end. */
  files: string[];
  /** Every call, in order, as "agent:Tool". */
  trail: string[];
  /** What each agent said to the person, in order. */
  said: { agent: string; text: string }[];
  /** Tool calls that came back as errors, as "agent:Tool — reason". */
  refusals: string[];
}

export interface EpisodeResult {
  score: Scorecard;
  observations: Observation[];
  registry: AgentRegistry;
  files: Map<string, string>;
  cleanup: () => void;
}

/** A box that keeps its files in a Map, so a scenario can assert on what landed. */
function memoryBox(files: Map<string, string>, overrides: Partial<BoxClient> = {}, wrote?: (path: string, content: string, reportPath?: string) => void, shell?: BoxClient["exec"]): BoxClient {
  const box = {
    executionScope: async (action: string) => action === "open" ? { id: crypto.randomUUID() } : { confirmed: true },
    ...overrides,
    exec: async (command: string) => {
      // Enough shell for a scenario: mkdir and echo-into-file are what agents actually reach for.
      const redirect = /^echo\s+"?(.*?)"?\s*>\s*(\S+)$/.exec(command.trim());
      if (redirect) {
        files.set(redirect[2]!, redirect[1]!);
        return { exit_code: 0, stdout: "", stderr: "" };
      }
      // A command that must fail, and a check that reads the files (INV-771): a verifier's bash
      // has to be able to say no, or every checklist command passes and the gate is theatre.
      const trimmed = command.trim();
      if (trimmed === "false") return { exit_code: 1, stdout: "", stderr: "" };
      const exit = /^exit\s+(\d+)$/.exec(trimmed);
      if (exit) return { exit_code: Number(exit[1]), stdout: "", stderr: "" };
      const testExists = /^test\s+-[ef]\s+(\S+)$/.exec(trimmed);
      if (testExists) return { exit_code: files.has(testExists[1]!) ? 0 : 1, stdout: "", stderr: "" };
      // Looking around is answered from the files (INV-693): a live model that runs `ls` and gets
      // "(ran) ls" back looks again, and spent a skill eval's whole budget doing so. Anything that
      // is not plain looking keeps the old answer, which scripted scenarios rely on.
      const looked = lookAround(files, command);
      if (looked !== undefined) return { exit_code: looked.exit, stdout: looked.stdout, stderr: "" };
      return { exit_code: 0, stdout: `(ran) ${command}`, stderr: "" };
    },
    writeFile: async (path: string, content: string, reportPath?: string) => {
      files.set(path, content);
      wrote?.(path, content, reportPath); // after the write has landed: throwing here is an acknowledgement that never arrived
      return { path, bytes_written: Buffer.byteLength(content) };
    },
    readFile: overrides.readFile ?? (async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`${path} does not exist`);
      return { path, content, total_lines: content.split("\n").length, truncated: false };
    }),
    // What delivery reads: the file exactly, so the delivery gate checks what a person would get.
    downloadFile: async (path: string) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`${path} does not exist`);
      return { path, size: Buffer.byteLength(content), media_type: "application/octet-stream", base64: Buffer.from(content).toString("base64") };
    },
    // What puts a file in a chat's outbox (DeliverFile, Tell): the bytes land as the text they are.
    uploadFile: async (path: string, base64: string) => {
      files.set(path, Buffer.from(base64, "base64").toString());
      return { path, size: Buffer.from(base64, "base64").length };
    },
    listDir: async (path: string) => ({
      path,
      entries: [...files.keys()]
        .filter(name => name.startsWith(path))
        .map(name => ({ name: name.slice(path.length).replace(/^\//, ""), type: "file", size: 0 })),
    }),
    ...(shell !== undefined ? { exec: shell } : {}), // a shell that takes its time (INV-2421); `box.exec` stays the memory box's
  };
  return new Proxy(box, {
    get: (target, property) =>
      property in target ? target[property as keyof typeof target] : async () => ({}),
  }) as unknown as BoxClient;
}

/**
 * `ls`, `cat`, `head`, `tail`, `wc -l`, `find`, `file`, `pwd`, `date`, `echo`, `cd` and `git` (always "not a
 * repository"), chained with `&&` or `;`, answered from the memory box's
 * files. Undefined for anything else, including any segment it does not recognise, so a command
 * that would do something is never half-simulated.
 */
/** What `date` says in a memory box: fixed, so an episode reads the same every run. */
const EPISODE_DATE = "Fri Sep 26 09:00:00 UTC 2026";

function lookAround(files: Map<string, string>, command: string): { stdout: string; exit: number } | undefined {
  const home = "/home/box/work";
  const out: string[] = [];
  let exit = 0;
  // Split into segments, keeping the operator that joins each to the next, so `&&` stops after a
  // failure the way a shell does and `;` carries on.
  const parts = command.split(/(&&|;)/);
  for (let index = 0; index < parts.length; index += 2) {
    const joiner = index === 0 ? ";" : parts[index - 1]!;
    if (joiner === "&&" && exit !== 0) break;
    const segment = parts[index]!.split("|")[0]!.replace(/\s+2>(&1|\/dev\/null)/g, "").trim();
    if (segment === "") continue;
    const words = segment.split(/\s+/).map(word => word.replace(/^["']|["']$/g, "").replace(/^~/, "/home/box"));
    const [verb, ...rest] = words;
    const args = rest.filter(arg => !arg.startsWith("-"));
    const said = (text: string, code = 0) => { out.push(text); exit = code; };
    if (verb === "pwd") said(home);
    else if (verb === "date") said(EPISODE_DATE);
    else if (verb === "cd") exit = 0;
    else if (verb === "echo") said(rest.join(" "));
    // There is no repository in a memory box, and saying so — with git's own status — is the honest answer.
    else if (verb === "git") said("fatal: not a git repository (or any of the parent directories): .git", 128);
    else if (verb === "find") {
      const found = findIn(files, rest, home);
      if (typeof found === "string") said(found, 1);
      else said(found.join("\n"));
    } else if (verb === "file") {
      const missing = args.filter(path => !files.has(path));
      said(args.map(path => `${path}: ${files.has(path) ? "data" : "cannot open (No such file or directory)"}`).join("\n"), missing.length > 0 ? 1 : 0);
    } else if (verb === "head" || verb === "tail") {
      const count = lineCount(rest);
      const missing = args.filter(path => !files.has(path));
      said(
        args.map(path => {
          const content = files.get(path);
          if (content === undefined) return `${verb}: cannot open '${path}' for reading: No such file or directory`;
          const lines = content.replace(/\n$/, "").split("\n");
          return (verb === "head" ? lines.slice(0, count) : lines.slice(-count)).join("\n");
        }).join("\n"),
        missing.length > 0 ? 1 : 0
      );
    } else if (verb === "ls") {
      const dir = (args[0] ?? home).replace(/\/$/, "");
      if (files.has(dir)) { said(dir.split("/").pop()!); continue; }
      const children = [...new Set([...files.keys()].filter(path => path.startsWith(`${dir}/`)).map(path => path.slice(dir.length + 1).split("/")[0]!))];
      if (children.length > 0) said(children.sort().join("\n"));
      else said(`ls: cannot access '${dir}': No such file or directory`, 2);
    } else if (verb === "cat") {
      const missing = args.filter(path => !files.has(path));
      said(args.map(path => files.get(path) ?? `cat: ${path}: No such file or directory`).join("\n"), missing.length > 0 ? 1 : 0);
    } else if (verb === "wc") said(args.map(path => `${(files.get(path) ?? "").split("\n").length - 1} ${path}`).join("\n"));
    else return undefined;
  }
  return { stdout: out.join("\n"), exit };
}

/** `-n N`, `-nN` or `-N` for head and tail; ten lines, as the real ones default to. */
function lineCount(words: readonly string[]): number {
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    if (word === "-n" && words[index + 1] !== undefined) return Math.max(0, Number(words[index + 1]) || 0);
    const joined = /^-n?(\d+)$/.exec(word);
    if (joined) return Number(joined[1]);
  }
  return 10;
}

/**
 * `find` over the memory box's files, honouring `-type f|d`, `-name` and `-maxdepth`. Any other
 * predicate is refused by name rather than ignored: an unfiltered list for `-mtime -1` would tell a
 * live model something false about the box. The memory box keeps no file times.
 */
function findIn(files: Map<string, string>, words: readonly string[], home: string): string[] | string {
  const root = (words[0] !== undefined && !words[0].startsWith("-") ? words[0] : home).replace(/\/$/, "");
  let type: "f" | "d" | undefined;
  let name: RegExp | undefined;
  let maxDepth = Number.POSITIVE_INFINITY;
  for (let index = words[0] === root ? 1 : 0; index < words.length; index++) {
    const word = words[index]!;
    if (word === "-type") { const value = words[++index]; if (value !== "f" && value !== "d") return `find: -type ${value ?? ""} is not supported in this box`; type = value; }
    else if (word === "-name" || word === "-iname") {
      const glob = words[++index] ?? "*";
      name = new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, word === "-iname" ? "i" : "");
    } else if (word === "-maxdepth") maxDepth = Number(words[++index] ?? "0");
    else if (word.startsWith("-")) return `find: ${word} is not supported in this box (it keeps no file times or owners)`;
  }
  const under = [...files.keys()].filter(path => path === root || path.startsWith(`${root}/`));
  const dirs = new Set<string>();
  for (const path of under) {
    let parent = path.slice(0, path.lastIndexOf("/"));
    while (parent.length > root.length) { dirs.add(parent); parent = parent.slice(0, parent.lastIndexOf("/")); }
  }
  const entries = [...(type === "d" ? [] : under.map(path => ({ path, kind: "f" as const }))), ...(type === "f" ? [] : [...dirs].map(path => ({ path, kind: "d" as const })))];
  return entries
    .filter(entry => entry.path.slice(root.length).split("/").length - 1 <= maxDepth)
    .filter(entry => name === undefined || name.test(entry.path.split("/").pop()!))
    .map(entry => entry.path)
    .sort();
}

function message(content: Anthropic.ContentBlock[], stop: Anthropic.Message["stop_reason"]): Anthropic.Message {
  return {
    id: "msg_scenario",
    type: "message",
    role: "assistant",
    model: "scenario",
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as Anthropic.Message;
}

export interface EpisodeOptions {
  personalHistory?: LabOptions;
  signal?: AbortSignal;
  historyPrecheck?: import("./history-precheck.ts").HistoryPolicy;
  skillProvenance?: import("./skill-provenance.ts").SkillProvenance;
  reviewWork?: import("./work-brief.ts").ReviewWork;
  /** The ceiling on what the host continues on its own (INV-1823); absent means the defaults. Needs `goalLoop` and `tasks`. */
  turnBudget?: import("./turn-budget.ts").TurnBudgetConfig;
  longWork?: { continuations?: number; activeHours?: number }; evalMode?: boolean; // an eval run: a missing tool is routed around (host/missing-tools.ts)
  workAttention?: import("../agents/work-attention.ts").WorkAttention;
  /** The agents the episode starts with. The first is the one the person talks to. */
  team: { name: string; description?: string; tools?: readonly string[]; toolPermissions?: ToolPermissions }[];
  /** What the person says, in order. Each is sent to the front agent and awaited. */
  says: string[];
  /** What the model does. Unused when `client` is given. */
  script?: Script;
  /**
   * A real model instead of the script (INV-693): the same stack, judged on what a model
   * actually chose. Used by the live skill evals, never by `npm test`.
   */
  client?: Anthropic;
  /** The provider the turn names in its requests; only meaningful with `client`. */
  provider?: ProviderProfile;
  /** A policy gate every tool call is checked against (INV-753); absent means allow, as before. */
  policy?: PolicyGate;
  /** This computer's folders and a daemon (INV-2394), or one made for the front agent once it exists; absent: nothing on this computer is reachable. */
  local?: import("./local-reach.ts").LocalReach | ((frontId: string) => import("./local-reach.ts").LocalReach);
  dispatchStudy?: import("./dispatch-study.ts").DispatchStudy;
  hostRunner?: import("./host-runner.ts").HostRunner;
  claims?: import("./claims.ts").Claims;
  /** The kind of box the team lives in; `host` is the person's own machine (INV-438, INV-1700). */
  boxKind?: "docker" | "attached" | "host";
  /** What the turns emit — tool_start, tool_end with the gate's verdict (INV-1664) — as the page would receive it. */
  onEvent?: (event: TurnEvent) => void;
  streamText?: boolean;
  onBusEvent?: (event: import("../agents/bus.ts").BusEvent) => void;
  turns?: import("./resume.ts").TurnLedger;
  scheduler?: import("./schedule.ts").Scheduler;
  /** Where each model call's usage is recorded, as the orchestrator's ledger would be. */
  usage?: import("./usage.ts").UsageLog;
  /**
   * The write-time memory judge (INV-1333). Absent clears every candidate, so episodes about other
   * things are unchanged; `"model"` uses the real one, whose prompt the script answers by its first line.
   */
  judge?: MemoryJudge | "model";
  /** Connected external tools, as the MCP manager offers them; absent means none. */
  mcp?: McpManager;
  templates?: import("./tools.ts").ToolContext["templates"];
  /** The fork ledger (docs/32): what Delegate records and the Jobs tool settles (INV-908). */
  pendingWork?: PendingWork;
  /** The durable inbox an installation always has: with it, what is admitted has an order (INV-3601). Absent, the bus keeps none. */
  inbox?: Inbox<InboundMessage>;
  /** A task board for the turns (INV-769): the Tasks and Goal tools need one to act on. */
  tasks?: TaskStore; resultChecks?: import("./result-check-policy.ts").ResultChecks;
  /** Where an Outbox draft waits for the person (INV-1739). */
  outbox?: OutboxDrafts;
  /** Comments on the agents' work (INV-3346): the Comments tool reads and answers them here. */
  comments?: import("./comments.ts").CommentLedger;
  /** A routine's declared sends and the gate on them (routine-outbound.ts, INV-2972): absent, a routine declares none. */
  routineOutbound?: import("./tools.ts").ToolContext["routineOutbound"];
  /** Where a Tell goes (INV-1853): the real teller over a page and a chat door's double. Absent: nobody is reachable. */
  tell?: Pick<import("./tell.ts").Teller, "tell">;
  /**
   * The continuation loop of goal mode (INV-770), built once the bus exists so it can wake
   * through it. The episode feeds it what the orchestrator would: a turn starting, a turn
   * finished, a continuation's report.
   */
  goalLoop?: (context: { bus: AgentBus; registry: AgentRegistry; tasks: TaskStore | undefined; files: Map<string, string> }) => GoalLoop;
  /** The watch over commands a turn let go of (INV-1461), built once the bus exists so its wakes reach the agents (INV-1741). */
  jobWatch?: (context: { bus: AgentBus; box: BoxClient }) => JobWatch;
  /** The completion gate (INV-771), built the same way. */
  goalGate?: (context: { bus: AgentBus; registry: AgentRegistry; tasks: TaskStore | undefined; files: Map<string, string> }) => GoalGate;
  /** Files the box starts with. */
  files?: Record<string, string>;
  /** The box's shell, instead of the memory box's: a command that takes its time (INV-2421). */
  shell?: BoxClient["exec"];
  /** Stops an episode that will not settle. Default 200. */
  maxRounds?: number;
  /**
   * Box operations a journey scripts (INV-480): a browser that answers with a fixed page,
   * say. Everything not given keeps the memory box's behaviour.
   */
  box?: Partial<BoxClient>;
  /** Called after each file write has landed in the memory box; throwing models a write whose acknowledgement was lost (INV-1823). */
  wrote?: (path: string, content: string, reportPath?: string) => void;
  /** A desktop index, so browser tools are offered and reach the scripted box rather than refusing for want of a display. */
  display?: number;
  /** Who has each desktop and which are lent, as the orchestrator keeps it (INV-2684). */
  displayLease?: DisplayLease;
  /** A credential vault, so `browser_fill_secret` and host secrets resolve (INV-1309). */
  vault?: Vault;
  /** The person's authenticated principal on what they say, as a door or the page stamps it (INV-2222). */
  principalId?: string;
  /** Awaited as a turn starts, before its prompt: the orchestrator's `turnOpening` (INV-2222). */
  turnOpening?: (agentId: string, inbound: readonly import("../agents/admitted-message.ts").InboundMessage[]) => Promise<void>;
  /** Skills the agents are offered, as the prompt would list them (INV-481); a function is read at each turn, as the host's cache is (INV-2222). */
  skills?: readonly Skill[] | (() => readonly Skill[]);
  /** Persisted history before the episode, including legacy compaction records. */
  history?: readonly HistoryEntry[];
  /** Script only the relevance decision, while retaining the production projection path. */
  selectMemory?: (prompt: string) => Promise<string | undefined>;
  /**
   * Wire the production memory path (INV-778): each person-driven turn is recorded for
   * batch extraction and a compaction flushes what it summarises, both through the
   * scripted model. Opt-in, because the extra model calls would surprise every script
   * that counts rounds.
   */
  memory?: boolean;
  /** The agents' spend lines (INV-1615), when an episode is about them. */
  spendLimits?: SpendLimits;
  /** The host's record of the person (INV-1653), when an episode is about what the agents are told of them. */
  person?: PersonRecords;
  /**
   * Drive concurrent channel arrivals through the real bus instead of sequential says.
   * `say` is one line of `says`, with the same after-turn bookkeeping, for a drive that
   * needs to change the world between turns.
   */
  /** Where AskSecret goes: the server's own asker over the episode's vault (INV-2496); absent, nowhere to ask. */
  askSecret?: import("./tools.ts").ToolContext["askSecret"];
  /** Where a question goes besides the page: a scenario with chat doors passes it to them (INV-2221). */
  askUser?: (input: { agentId: string; agentName: string; question: string }) => string | undefined;
  drive?: (context: {
    bus: AgentBus; registry: AgentRegistry; frontId: string; files: Map<string, string>;
    surfaces: ReadonlyMap<string, SurfaceRecord>; goalLoop?: GoalLoop;
    say: (line: string, workRelation?: "new" | "continue") => Promise<void>;
    /** The board's sweep of reviews, as the server runs it hourly and at start. */
    sweep: (now?: Date) => string[];
  }) => Promise<void>;
}

/**
 * Runs one episode to quiet and scores it.
 *
 * "To quiet" is the bus going idle: every queued message consumed, every turn finished. A
 * scenario that never settles hits `maxRounds` and the scorecard says so rather than hanging.
 */
export async function runEpisode(options: EpisodeOptions): Promise<EpisodeResult> {
  const home = mkdtempSync(join(tmpdir(), "agentbox-scenario-"));
  // An installation always keeps the ledger, and a fork stands on its record there (INV-3529): an episode has one too.
  const ledger = options.pendingWork ?? new PendingWork(join(home, "pending-work.jsonl"));
  if (options.pendingWork === undefined) ledger.forks = new ForkEvents(join(home, "fork-events.jsonl"));
  const registry = new AgentRegistry(home);
  const files = new Map<string, string>(Object.entries(options.files ?? {}));
  const box = memoryBox(files, options.box ?? {}, options.wrote, options.shell);
  // The real mirror over the memory box, so the standing files (INV-777) land where the tools
  // and the prompt expect them, exactly as the orchestrator syncs them.
  const mirror = new MemoryMirror({ registry, box: () => box });
  const observations: Observation[] = [];
  const shownSurfaces = new Map<string, SurfaceRecord>();
  const rounds = new Map<string, number>();
  let clock = 0;
  let calls = 0;
  const maxRounds = options.maxRounds ?? 200;

  for (const member of options.team) {
    // The box is named rather than defaulted, the same rule the guard test holds every other
    // create site to: an episode's team lives in the episode's own box.
    const created = registry.create({
      name: member.name,
      boxId: registry.box.id,
      ...(member.description !== undefined ? { description: member.description } : {}),
      ...(member.tools !== undefined ? { tools: member.tools } : {}),
    });
    if (member.toolPermissions !== undefined) registry.update(created.id, { toolPermissions: member.toolPermissions });
  }
  // The agents' own ask-before settings (INV-1664), read from this episode's roster as the orchestrator reads its own.
  if (options.policy !== undefined && options.policy.agentPermissions === undefined) options.policy.agentPermissions = (agentId, turnId) => permissionsInEffect(registry, agentId, turnId); // held per turn (INV-1669)
  const front = registry.list()[0]!;
  const local = typeof options.local === "function" ? options.local(front.id) : options.local;
  for (const entry of options.history ?? []) registry.appendTranscript(front.id, entry);

  // One responder for both wires: the turn loop streams, the summariser and the memory
  // extractor call `create` (INV-778). A script tells them apart by what opened the call.
  const respond = async ({ params }: { params: Anthropic.MessageCreateParams }) => {
    calls += 1;
    if (calls > maxRounds) return message([{ type: "text", text: "(scenario cut: too many rounds)" } as Anthropic.ContentBlock], "end_turn");
    const system = toldBy(params);
    // Which agent this is: the profile section names it, and the roster does not.
    // "Your name is X." is the one line that identifies whose turn this is (prompt.ts,
    // profileSection). Matched exactly rather than by any mention, since the roster names
    // every teammate in the same prompt.
    const named = /Your name is ([^.\n]+)\./.exec(system)?.[1]?.trim();
    const agent = named ?? "unknown";
    const key = `${agent}:${params.messages.length}`;
    const round = rounds.get(agent) ?? 0;
    rounds.set(agent, round + 1);
    void key;
    const first = saidIn(params.messages.slice(0, 1))[0];
    const opened = typeof first?.content === "string" ? first.content : "";
    const offered = (params.tools ?? []).map(tool => ("name" in tool ? String(tool.name) : ""));
    const toolSchemaBytes = Buffer.byteLength(JSON.stringify(params.tools ?? []), "utf8");
    const toolChoice = params.tool_choice;
    const reply = await options.script!({ agent, system, round, opened, offered, toolChoice, toolSchemaBytes, messages: saidIn(params.messages) });
    if (reply === undefined) return message([{ type: "text", text: "" } as Anthropic.ContentBlock], "end_turn");
    if ("say" in reply) {
      observations.push({ at: clock++, agent, kind: "say", text: reply.say });
      return message([{ type: "text", text: reply.say } as Anthropic.ContentBlock], reply.stop ?? "end_turn");
    }
    if ("calls" in reply) {
      const blocks = reply.calls.map(({ call, input }) => {
        observations.push({ at: clock++, agent, kind: "call", name: call, input });
        return { type: "tool_use", id: `t${clock}`, name: call, input } as unknown as Anthropic.ContentBlock;
      });
      return message(blocks, "tool_use");
    }
    observations.push({ at: clock++, agent, kind: "call", name: reply.call, input: reply.input });
    return message(
      [...(reply.saying !== undefined ? [{ type: "text", text: reply.saying } as Anthropic.ContentBlock] : []),
        { type: "tool_use", id: `t${clock}`, name: reply.call, input: reply.input } as unknown as Anthropic.ContentBlock],
      "tool_use"
    );
  };
  const scripted = fakeModel(respond, { create: respond, streamText: options.streamText === true });
  if (options.client === undefined && options.script === undefined) throw new Error("runEpisode needs a script or a client");
  const client = options.client ?? scripted;

  // The host's handoff for a conversation whose summary is at its bound (INV-2642), written by the same scripted model:
  // a script tells the call apart by its system text, and one that says nothing leaves the conversation as it was.
  const rollover = new ConversationRollover({
    ask: async (_agentId, request) => {
      const response = await client.messages.create({ model: "scenario", max_tokens: request.maxTokens, system: request.system, messages: [{ role: "user", content: request.prompt }] });
      const text = response.content.flatMap(block => (block.type === "text" ? [block.text] : [])).join("\n");
      return text.trim() === "" ? undefined : { text, truncated: response.stop_reason === "max_tokens" };
    },
    log: () => {},
  });
  const rememberer = options.memory === true
    ? new Rememberer({
        registry,
        client,
        provider: { label: "scenario", model: "scenario", maxTokens: 1024 } as ProviderProfile,
        externalTool: tool => readsExternalContent(tool) || options.mcp?.pollutesMemory?.(tool) === true,
        // The judge (INV-1333) is scripted like the model: an episode that is not about it clears everything.
        ...(options.judge === "model"
          ? {}
          : { judge: options.judge ?? (async input => input.candidates.map(() => ({ fromContent: { answer: false, confidence: 1 }, narrowsRules: { answer: false, confidence: 1 }, contradicts: { answer: false, confidence: 1 }, duplicate: { answer: false, confidence: 1 } }))) }),
      })
    : undefined;
  let goalLoop: GoalLoop | undefined;
  let turnEnded: ((turnId: string) => void) | undefined;
  let goalGate: GoalGate | undefined;
  let jobWatch: JobWatch | undefined;
  const focus=options.workAttention ?? new WorkAttention(undefined,(id,conversation)=>registry.contextStore(id,conversation).current().epoch,
    options.tasks?.workRoots, undefined, options.personalHistory?.historyPin, person => options.personalHistory?.labs?.choices(person));
  if(options.tasks){if(options.evalMode)options.tasks.evalMode=true;focus.attach(options.tasks.workRoots);}
  const bus: AgentBus = new AgentBus(registry, (record, inbound, signal, conversation, _acknowledge, { turnId, executionId }) =>
    runGoalTurn(goalLoop, goalGate, record.id, conversation, inbound, onGoalTurn => runForOutcome(signal, async onEnd => {
    await options.turnOpening?.(record.id, inbound);
    if (goalLoop === undefined && goalGate?.verifierMayRun(inbound) === false) return;
    for (const inboundMessage of inbound) {
      if (inboundMessage.fromId !== "user") {
        observations.push({
          at: clock++,
          agent: registry.tryGet(inboundMessage.fromId)?.profile.name ?? inboundMessage.fromId,
          kind: "message",
          to: record.profile.name,
          text: inboundMessage.text,
        });
      }
    }
    observations.push({ at: clock++, agent: record.profile.name, kind: "turn", text: conversation });
    await runTurn(record, inbound, options.signal ? AbortSignal.any([signal, options.signal]) : signal, {
      ...(options.reviewWork ? { reviewWork: options.reviewWork } : {}),
      ...(options.scheduler?.turnReads(record.id, registry.boxOf(record.id).id, registry, options.turns)),
      routineRunOf: (c: string) => scenarioRunOf(bus, c),
      onEnd, turnId, executionId,
      client,
      ...(inbound[0]?.resumeOf !== undefined ? { resumeOf: inbound[0].resumeOf } : {}), // as the orchestrator hands a resumed turn its marker
      ...(options.provider !== undefined ? { provider: options.provider } : {}),
      ...(options.policy !== undefined ? { policy: options.policy } : {}), ...(options.boxKind !== undefined ? { boxKind: options.boxKind } : {}), ...(local !== undefined ? { local } : {}),
      ...(options.claims !== undefined ? { claims: options.claims } : {}), ...(options.evalMode === true ? { evalMode: true } : {}),
      ...(options.personalHistory ? turnLabs(options.personalHistory, inbound[0]) : {historyPrecheck: options.historyPrecheck && { allow: options.historyPrecheck, held: () => new Map() }}),
      hostRunner: options.hostRunner,
      skillProvenance: options.skillProvenance,
      dispatchStudy: options.dispatchStudy,
      ...(options.onEvent !== undefined ? { onEvent: options.onEvent } : {}),
      ...(options.turns !== undefined ? { turns: options.turns } : {}),
      ...(options.usage !== undefined ? { usage: options.usage } : {}),
      ...(options.mcp !== undefined ? { mcp: options.mcp } : {}),
      ...(options.templates !== undefined ? { templates: options.templates } : {}),
      ...(options.tasks !== undefined ? { tasks: options.tasks } : {}), ...(options.resultChecks ? { resultChecks: options.resultChecks } : {}),
      ...(options.outbox !== undefined ? { outbox: options.outbox } : {}), ...(options.tell !== undefined ? { tell: options.tell } : {}),
      ...(options.comments !== undefined ? { comments: options.comments } : {}),
      ...(options.routineOutbound !== undefined ? { routineOutbound: options.routineOutbound } : {}),
      pendingWork: ledger,
      ...(acpDelegates !== undefined ? { acpDelegates } : {}),
      ...(options.spendLimits !== undefined ? { spendLimits: options.spendLimits } : {}),
      ...(jobWatch !== undefined ? { jobWatch } : {}),
      ...(options.person !== undefined ? { person: (principalId: string | undefined) => options.person!.render(principalId ?? options.person!.operator, "the operator") } : {}),
      registry,
      bus,
      box,
      resolution: undefined,
      ...(options.selectMemory !== undefined ? { selectMemory: options.selectMemory } : {}),
      // Which desktop the turn drives, as the orchestrator answers it: one lent to its conversation, else the agent's own (INV-2684).
      ...((desk = turnDesktop(options.displayLease, record.id, conversation, options.display)) => desk.displayIndex !== undefined ? { displayIndex: desk.displayIndex, desktopLent: desk.lent } : {})(),
      ...(options.displayLease !== undefined ? { display: options.displayLease } : {}),
      ...(options.vault !== undefined ? { vault: options.vault } : {}), ...(options.askSecret !== undefined ? { askSecret: options.askSecret } : {}),
      ...(options.skills !== undefined ? { skills: typeof options.skills === "function" ? options.skills() : options.skills } : {}),
      conversation,
      syncStanding: (agentId: string) => mirror.sync(agentId),
      rollover,
      ...(rememberer !== undefined
        ? { onSummarised: (agentId: string, conversationId: string, entries: readonly HistoryEntry[]) => { void rememberer.flush(agentId, conversationId, entries).catch(() => {}); } }
        : {}),
      askUser: async (input: { agentId: string; agentName: string; question: string }) => {
        const where = options.askUser?.(input) ?? "in the app"; // counted once it was delivered, not before
        observations.push({ at: clock++, agent: input.agentName, kind: "call", name: "AskUser:delivered", input: { question: input.question } });
        return where;
      },
      // The host's own validation (docs/79), so a scenario proves what a box would accept.
      showUI: async (input: { agentId: string; agentName: string; conversation?: string; surface: string; components?: unknown; data?: unknown; title?: string; close?: boolean; work?: import("../agents/work-attention.ts").WorkStamp }) => {
        const key = `${input.agentId}/${input.conversation ?? "main"}/${input.surface}`;
        const compiled = compileSurface(input, shownSurfaces.get(key));
        if (!compiled.ok) return { error: compiled.reason };
        if (input.close === true) shownSurfaces.delete(key);
        else shownSurfaces.set(key, { agentId: input.agentId, agentName: input.agentName, conversation: input.conversation ?? "main", surfaceId: input.surface, ...(input.work ? { work: input.work } : {}), messages: compiled.full, at: "" });
        observations.push({ at: clock++, agent: input.agentName, kind: "call", name: "ShowUI:delivered", input: { surface: input.surface, messages: compiled.send.length } });
        return { where: "in the app" };
      },
      onGoalTurn, turnBudget: options.turnBudget,
      continueAcrossBudget: (slice: BudgetSlice) => goalLoop !== undefined && goalLoop.registerContinuation(slice, longRequestLimits(options.longWork)),
      ...(goalGate !== undefined ? { goalGate } : {}),
    } as never);
  }, () => {})), event => { // how it ended is a value, as the orchestrator has it (INV-2850)
    options.onBusEvent?.(event);
    if (event.type === "turn_ended") turnEnded?.(event.turnId);
    if (event.type === "turn_ended") goalLoop?.onTurnFinished(event.agentId);
  }, options.inbox, false, (agentId, message) => admitProgressMessage(options.tasks, agentId, message), focus, options.tasks?.workRoots.admission(focus));
  bus.spentReports = spentReports({ registry, pendingWork: ledger });
  // Explicit history fixtures represent an already-admitted interrupted work, as a real resume does.
  if (options.history?.length) bus.workAttention!.existing(front.id, "main", "scenario-existing-work");
  // Engines kept alive as sessions (docs/81): the bus delivers their notes, as the orchestrator's does.
  const acpDelegates =
    options.pendingWork !== undefined
      ? new AcpDelegates({
          current: (agent, scope) => parentCurrent({registry, bus, tasks: options.tasks, policy: options.policy, routineRunOf: c => scenarioRunOf(bus, c)}, agent, scope),
          pendingWork: options.pendingWork,
          ...(options.policy !== undefined ? { policy: options.policy } : {}),
          deliver: (agentId, text, conv, workId) => {
            bus.deliverSystem(agentId, text, conv, workId);
          },
          eventsTimeoutMs: 300,
          consentPollMs: 5,
        })
      : undefined;
  // A task whose last blocker closed wakes its assignee (INV-1740), wired as the orchestrator wires it.
  if (options.tasks !== undefined) watchDependencies(options.tasks, (task, text) => {
    bus.deliverSystem(task.assigneeId!, text, task.conversation ?? "main", workOf(task), undefined, undefined, undefined, {taskBinding:{taskId:task.id,role:"executor"}}); });
  // A person's word on waiting work reaches its member and starts a turn (INV-1923), wired as the orchestrator wires it.
  if (options.tasks !== undefined) wakeOnPersonWord(options.tasks, bus, id => registry.has(id));
  goalLoop = options.goalLoop?.({ bus, registry, tasks: options.tasks, files });
  if (options.tasks !== undefined) options.tasks.owes = owesOf({ bus, ...(options.policy !== undefined ? { policy: options.policy } : {}), pendingWork: ledger });
  options.tasks?.onChange(task => { goalLoop?.onTaskChanged(task); taskAttentionChanged(bus, task); });
  // A person's delivered request ends unless their word changes something (INV-1904), wired as the orchestrator wires it, a running check included.
  const board = options.tasks, settleWorld = { isAgent: (id: string) => registry.has(id), checking: () => false, ...(options.resultChecks ? { checks: options.resultChecks } : {}),
    turnRunning: (id: string) => bus.flight.all().some(turn => turn.turnId === id) };
  if (board && options.resultChecks) board.resultChecks = options.resultChecks;
  if (board) board.turnRunning = settleWorld.turnRunning;
  if (board) turnEnded = turnId => settleDeliveredBy(board, turnId, { board, ...settleWorld });
  // The board's sweep, as the server runs it hourly and at start: the same rule and the same world as every other entrance.
  const sweep = (now = new Date()): string[] => board ? settleReviews(board, { board, ...settleWorld }, now) : [];
  jobWatch = options.jobWatch?.({ bus, box });
  goalGate = options.goalGate?.({ bus, registry, tasks: options.tasks, files });

  const say = async (line: string, workRelation?: "new" | "continue"): Promise<void> => {
    const before = registry.readTranscript(front.id).length;
    bus.sendFromUser(front.id, line, { execution: personRoot(options.principalId), workRelation, ...(options.personalHistory ? {personId: options.principalId} : {}), principalId: options.principalId });
    await bus.wake(front.id);
    await bus.idle();
    // A fork's report is handed over after its turn ended, once its record has what became of it: quiet is after that.
    const forks = () => ledger.open().filter(row => row.kind === "fork");
    if (options.pendingWork === undefined) for (const end = Date.now() + 2000; forks().length > 0 && Date.now() < end;) { await new Promise(resolve => setTimeout(resolve, 5)); await bus.idle(); }
    if (options.pendingWork === undefined && forks().length > 0) console.error(`[scenario] read with fork(s) still unreported after 2s: ${forks().map(row => row.id).join(", ")}`);
    if (rememberer === undefined) return;
    // The orchestrator's after-turn bookkeeping, on the same terms: the reply read back
    // from the transcript, cited by conversation and time. Settled before the next line,
    // so a scenario asserts on a ledger that has caught up — the production path does not wait.
    const written = registry.readTranscript(front.id).slice(before) as { role?: string; kind?: string; text?: string; at?: string }[];
    const said = written.filter(entry => entry.role === "assistant" && entry.kind === undefined && entry.text).map(entry => entry.text!).join("\n\n");
    const last = written[written.length - 1];
    const external = turnReadOutside(
      registry.readTranscript(front.id) as HistoryEntry[],
      before,
      tool => readsExternalContent(tool) || options.mcp?.pollutesMemory?.(tool) === true
    );
    if (said !== "") await rememberer.record({ agentId: front.id, ...summariseExchange(line, said, "person"),
      ref: memoryRef("main", new Date()), conversation: "main", ...(last?.at !== undefined ? { at: last.at } : {}), ...(external ? { external: true } : {}) });
    await rememberer.settle(front.id);
  };
  if (options.drive !== undefined) await options.drive({ bus, registry, frontId: front.id, files, surfaces: shownSurfaces, say, sweep, ...(goalLoop !== undefined ? { goalLoop } : {}) });
  await new Promise(resolve => setImmediate(resolve)); // a settle the last step queued (INV-1904) lands before the episode is read
  for (const line of options.says) await say(line);

  // Errors are read off the transcripts: a refused tool is the rail doing its job, and a
  // scenario asserts on it by name.
  const refusals: string[] = [];
  let questionsRefused = 0;
  for (const record of registry.list()) {
    for (const conversation of [...new Set(["main", ...registry.listConversations(record.id).map(item => item.id)])]) {
      type ResultsEntry = { kind?: string; blocks?: { is_error?: boolean; content?: unknown }[] };
      for (const entry of registry.readAllContextTranscripts(record.id, conversation) as ResultsEntry[]) {
        if (entry.kind !== "results") continue;
        for (const block of entry.blocks ?? []) {
          if (block.is_error !== true) continue;
          const text = Array.isArray(block.content)
            ? (block.content as { text?: string }[]).map(part => part.text ?? "").join(" ")
            : String(block.content ?? "");
          refusals.push(`${record.profile.name}: ${text.slice(0, 140)}`);
          if (/Not asked|cannot ask the person|Decide this one yourself/i.test(text)) questionsRefused += 1;
        }
      }
    }
  }

  const trail = observations.filter(o => o.kind === "call").map(o => `${o.agent}:${o.name}`);
  const said = observations.filter(o => o.kind === "say").map(o => ({ agent: o.agent, text: o.text ?? "" }));
  const firstAnswer = observations.findIndex(o => o.kind === "say" && (o.text ?? "").trim() !== "");
  const score: Scorecard = {
    rounds: calls,
    turns: observations.filter(o => o.kind === "turn").length,
    questions: trail.filter(name => name.endsWith(":AskUser:delivered")).length,
    questionsRefused,
    cards: trail.filter(name => name.endsWith(":ShowUI:delivered")).length,
    callsBeforeFirstAnswer:
      firstAnswer < 0
        ? trail.length
        : observations.slice(0, firstAnswer).filter(o => o.kind === "call" && !String(o.name).includes(":")).length,
    peerMessages: observations.filter(o => o.kind === "message").length,
    agents: registry.list().map(record => record.profile.name),
    files: [...files.keys()].sort(),
    trail,
    said,
    refusals,
  };

  // The three records of how far a piece of work has got may not contradict each other once the episode is over (docs/99 §4).
  const contradictions = (options.tasks?.list() ?? []).flatMap(task => executionDisagreement(task) ?? []);
  if (contradictions.length > 0) throw new Error(`work records contradict each other: ${contradictions.join("; ")}`);
  return { score, observations, registry, files, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}
