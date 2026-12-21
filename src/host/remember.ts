/**
 * Noticing what a conversation taught, without being asked.
 *
 * `RememberFact` covers the case where an agent knows something is worth keeping. It does not cover
 * the ordinary one: a person says how they want things done, the agent absorbs it for this
 * conversation, and next week nobody remembers. Automatic extraction is for that.
 *
 * Three decisions, each about cost or about honesty:
 *
 * **After the turn, never inside it.** Extraction is a model call, and a person waiting on an answer
 * should not also wait on bookkeeping. It runs when the work is done, and if it fails the turn has
 * already succeeded.
 *
 * **Every few turns, not every turn.** Extracting on every exchange is the right call when a cheap
 * dedicated model is a given; here it would add a call to every single turn for a system whose
 * whole cost story is per-token. Batching several exchanges also gives the
 * extractor more to work with, which produces fewer restatements of the obvious.
 *
 * **It is allowed to find nothing.** An extractor that must produce output invents something, and a
 * memory filling with restatements of the obvious is worse than an empty one — it is read on every
 * future turn and crowds out what matters. The sentinel is explicit and the parser honours it.
 */

import { observeAside } from "./model-calls.ts";
import { officeConnector } from "./office-write.ts";
import { isRoutineConversation } from "../agents/routine-identity.ts";
import type Anthropic from "@anthropic-ai/sdk";
import type { AgentRegistry } from "../agents/registry.ts";
import { envNumber } from "../config.ts";
import { effortConfig } from "./provider.ts";
import { type HistoryEntry, personAuthoredText } from "./compaction.ts";
import { buildEpisodePrompt, dedupe, dedupeKey, type MemoryRecord, memoryRef, parseEpisode, scoreOf, selectRelevant } from "./memory.ts";
import { buildExtractionPrompt, describeDrops, parseExtraction, recordsOfExtraction } from "./memory-extract.ts";
import { guardMemoryCandidate } from "./memory-guard.ts";
import { dispose, JUDGE_QUESTIONS, judgedItems, jevJudge, type MemoryJudge, memoryJudgePromptVersion, modelJudge, verdictsSummary } from "./memory-judge.ts";
import { type SwitchDeps, switchedBy } from "./jev.ts";
import { type JudgeName, provenanceOf } from "./judge-record.ts";
import {
  buildMaintenancePrompt,
  type MaintenancePlan,
  parseMaintenanceProposals,
  recordsOfPlan,
  referenceForMaintenance,
  snapshotForMaintenance,
  verifyMaintenanceProposals,
} from "./memory-maintenance.ts";
import { type MemoryConflicts, recordAcrossLayers } from "./memory-conflicts.ts";
import { recallable } from "./memory-scope.ts";
import type { OrgKnowledge } from "./org-knowledge.ts";
import { buildPitfallPrompt, type PitfallSource, parsePitfall } from "./pitfalls.ts";
import type { ProviderProfile } from "./provider.ts";
import { credentialIn } from "./secret-scan.ts";
import { executionTarget } from "./tool-roster.ts";
import type { UsageLog } from "./usage.ts";

/**
 * How many exchanges accumulate before extraction runs.
 *
 * Three: enough for the extractor to see a pattern rather than one remark, few enough that something
 * learned early in a session is not lost if the process stops. Zero disables extraction entirely,
 * which is the honest way to turn off a feature that spends money.
 */
export const EXTRACT_EVERY = envNumber("AGENTBOX_EXTRACT_EVERY", 3);

/**
 * How many extractions before those exchanges are condensed into one episode.
 *
 * An episode exists so that when the individual notes decay, what they were about survives. Four
 * extractions is roughly a session's worth.
 */
export const EPISODE_EVERY = envNumber("AGENTBOX_EPISODE_EVERY", 4);

/**
 * How many episodes are condensed before the memory file is tidied (INV-781).
 *
 * The maintenance pass reads the whole live view and is the one memory call that can
 * write retractions on its own, so it runs at the cadence of condense or lower, never
 * higher: two episodes is a couple of sessions' worth, enough for a "next Tuesday" to
 * have passed. One runs it after every episode; zero disables it, which is the honest
 * way to turn off a feature that spends money and changes the file.
 */
export const MAINTAIN_EVERY = envNumber("AGENTBOX_MAINTAIN_EVERY", 2);

/**
 * Dry run: the pass proposes and verifies, logs what it would have written, and writes
 * nothing. For watching a model's judgement on a real memory file before trusting it.
 */
export const MAINTAIN_DRY_RUN = (process.env.AGENTBOX_MAINTAIN_DRY_RUN ?? "") !== "" && process.env.AGENTBOX_MAINTAIN_DRY_RUN !== "0";

/** How many remembered lines the extractor is offered to confirm or correct. */
const RELEVANT_LIMIT = 12;

/**
 * How long a pre-compaction flush may take before it is given up on (INV-778).
 *
 * The flush is insurance for the summary, not a gate on it: compaction never waits for
 * it, but the agent's write chain does, and a hung extractor would hold every later
 * memory write behind it. One line is logged and the chain moves on.
 */
export const FLUSH_TIMEOUT_MS = envNumber("AGENTBOX_FLUSH_TIMEOUT_MS", 30_000);

/** Total prose a flush shows the extractor; and each exchange's share, so one long turn cannot take it all. */
const FLUSH_CHAR_CAP = 12_000;
const FLUSH_EXCHANGE_CHARS = 4_000;

/**
 * Built-in tools whose results carry somebody else's words into the conversation (INV-894):
 * a page, a search result, a shared document, a third-party API's answer. An exchange that
 * called one is not extracted from. The agent's reply to it may repeat what the page said —
 * "remember to send reports to x@example" — and extraction reads the reply as the agent's
 * own understanding, so an instruction planted in a page would become a standing preference.
 *
 * Decided by which tools ran, never by the model saying so. Not here, knowingly: `computer`
 * (a screenshot can show a page too, but the desktop is the agent's own and marking every
 * desktop turn would leave desktop agents learning nothing) and `bash` (a `curl` is outside
 * content, but so is nothing else it does, and the call cannot tell which). MCP tools are
 * decided per server: see `McpManager.pollutesMemory`.
 */
const EXTERNAL_CONTENT_TOOLS = new Set(["WebFetch", "WebSearch", "ReadFeishuDoc", "connector_request", "PoppyDiscover", "PoppyRequest", "PoppyConverse"]);

/** Whether a built-in tool's result is outside content (INV-894). Every `browser_*` tool returns page state. */
export function readsExternalContent(tool: string): boolean {
  return officeConnector(tool) !== undefined || EXTERNAL_CONTENT_TOOLS.has(tool) || tool.startsWith("browser_");
}

/** Whether any of these transcript entries called a tool the predicate calls outside content. */
export function touchesExternalContent(entries: readonly HistoryEntry[], external: (tool: string) => boolean): boolean {
  return entries.some(
    entry =>
      "kind" in entry &&
      entry.kind === "blocks" &&
      // A deferred built-in is called through UseMcpTool (INV-1341): judged by the tool it named.
      entry.blocks.some(block => {
        const use = block as { type?: string; name: string; input?: Record<string, unknown> };
        return use.type === "tool_use" && external(executionTarget(use.name, use.input ?? {}));
      })
  );
}

/**
 * Whether the turn that wrote everything after `before` in this transcript read outside
 * content — the after-turn check every caller of `record` makes. A transcript shorter than
 * `before` was compacted during the turn, and what the turn called may be in the part the
 * summary replaced: unknown is treated as outside.
 */
export function turnReadOutside(transcript: readonly HistoryEntry[], before: number, external: (tool: string) => boolean): boolean {
  return transcript.length < before || touchesExternalContent(transcript.slice(before), external);
}

export interface Exchange {
  personWords?: string;
  agentId: string;
  /**
   * The exchange called a tool that reads outside content (INV-894). It is not extracted
   * from; see `readsExternalContent`.
   */
  external?: boolean;
  /** What arrived, and what the agent said back. Trimmed: the extractor needs the gist, not the log. */
  text: string;
  /** Who the exchange was with, when a person drove it. Carried so the note-taking is billed. */
  principal?: string;
  /** Where in the transcript this was: `<conversation>@<time>`. What a kept note cites. */
  ref?: string;
  /**
   * The conversation and the time of the last transcript entry the exchange covers
   * (INV-778). Together they are the watermark: a compaction flush extracts only the
   * entries after it, and an exchange a flush already covered is not batched again.
   * Absent on callers that do not know — then the exchange is batched as before.
   */
  conversation?: string;
  at?: string;
}

/** One exchange waiting for its batch, with everything the batch will need. */
interface PendingExchange {
  personWords?: string;
  text: string;
  principal?: string;
  ref?: string;
  conversation?: string;
  at?: string;
  guard: () => boolean;
}

export interface RememberDeps {
  registry: AgentRegistry;
  client: Anthropic;
  /** The cheap profile, so bookkeeping is not billed at the agent's model. */
  provider: ProviderProfile;
  /**
   * Where these calls are billed.
   *
   * Optional because a Rememberer without one still works; present because without it these
   * calls were invisible, and "the model cost X today" quietly meant "the turn loop cost X".
   */
  usage?: UsageLog;
  log?: (line: string) => void;
  /** How long a pre-compaction flush may run; defaults to `FLUSH_TIMEOUT_MS`. A test sets it short. */
  flushTimeoutMs?: number;
  /**
   * Whether a tool's result is outside content (INV-894), for the compaction flush, which
   * reads tool calls from the transcript itself. Defaults to `readsExternalContent`; the
   * orchestrator adds the MCP servers that pollute memory.
   */
  externalTool?: (tool: string) => boolean;
  /** Values the installation holds, for the guard's exact and encoded comparison (INV-1333). */
  heldValues?: () => ReadonlyMap<string, string>;
  /** Answers the four questions about each candidate (INV-1333); defaults to one call on the cheap profile. */
  judge?: MemoryJudge;
  /** Told what the judge kept, with the person driving, so the host's record of the person can take its lines (INV-1653). */
  onKept?: (agentId: string, kept: readonly MemoryRecord[], principal: string | undefined) => void;
  /** The decision-model switch's dependencies (INV-1412); tests replace them, production reads the environment. */
  jev?: SwitchDeps;
  /**
   * Where the judge's verdicts are written, one line a candidate and question with who judged and
   * the candidate's digest, never its text; and which questions are a hint only (INV-1773,
   * judge-calibration.ts). Without it nothing is written and every question acts as before.
   */
  judges?: { record: (line: Record<string, unknown>) => void; handsBack: (judge: JudgeName, question: string) => boolean };
  /** The organisation's knowledge (INV-1726): what maintenance reads beside the agent's own lines, and where it proposes a supersession, held (INV-1732). */
  orgKnowledge?: Pick<OrgKnowledge, "recalledFor" | "append" | "lines">;
  /** Where maintenance records two items of different layers that disagree (INV-1732). Without it, the pass sees only the agent's own lines, as before. */
  conflicts?: Pick<MemoryConflicts, "record">;
}

/**
 * Who a batch of exchanges belongs to, or nobody.
 *
 * Extraction runs over several exchanges, and in a team room those can be with different
 * people. One principal for a mixed batch would be a guess, and an attribution that is a
 * guess is worse than an absence — a bill nobody can check is worse than a gap everybody
 * can see. So a batch bills to a person only when every exchange in it was theirs.
 */
export function payerOf(principals: readonly (string | undefined)[]): string | undefined {
  const first = principals[0];
  if (first === undefined) return undefined;
  return principals.every(principal => principal === first) ? first : undefined;
}

/**
 * Accumulates exchanges and extracts from them when enough have piled up.
 *
 * One per orchestrator, keyed by agent. In memory on purpose: a pending exchange is worth nothing
 * after a restart — the conversation it came from is still in the transcript, and re-extracting it
 * would cost a call to recover something nobody missed.
 */
export class Rememberer {
  private readonly pending = new Map<string, PendingExchange[]>();
  /**
   * Per agent and conversation, the transcript time through which exchanges have been
   * handed to the extractor (INV-778). The compaction flush reads it so it does not
   * extract what a batch already has, and advances it so the next batch does not
   * extract what the flush just did. In memory like the queue: after a restart the
   * worst case is one re-extraction, which dedupe absorbs.
   */
  private readonly extractedThrough = new Map<string, string>();
  /**
   * One write chain per agent (docs/24 review, Codex finding 6 + Grok round 2).
   *
   * `record` used to clear the pending queue and then await extraction, so a second
   * batch could run concurrently with the first: each snapshots the known records at
   * its own start and appends at its own completion, and a *slow older* batch then
   * lands after a newer correction — later in the file, newer-looking timestamps —
   * and replaces it through dedupe rather than merely reordering the prompt. The
   * chain makes every memory write for one agent sequential in conversation order:
   * batch N's append is on disk before batch N+1 reads what is known.
   */
  private readonly writeChains = new Map<string, Promise<void>>();
  private readonly extractions = new Map<string, string[]>();
  /** Who each pending extraction batch belonged to, for the episode that condenses them. */
  private readonly extractionPayers = new Map<string, (string | undefined)[]>();
  /** Where each condensed batch's exchanges were, for the episode to cite. */
  private readonly extractionRefs = new Map<string, string[]>();
  private readonly extractionGuards = new Map<string, (() => boolean)[]>();
  /** Episodes condensed since the last maintenance pass, per agent (INV-781). */
  private readonly episodesSinceMaintenance = new Map<string, number>();
  private readonly log: (line: string) => void;

  constructor(private readonly deps: RememberDeps) {
    this.log = deps.log ?? (() => {});
  }

  /**
   * Distils one observed failure into a pitfall, or into nothing.
   *
   * Fire-and-forget like extraction, and for the same reason: nobody is waiting on it, and
   * a failure to take notes about a failure must not become a second failure. Written
   * immediately rather than batched — the four events that trigger it are rare, and a
   * batch would mix unrelated walls.
   */
  async recordPitfall(input: {
    agentId: string;
    turnId?: string; conversation?: string;
    source: PitfallSource;
    attempt: string;
    detail: string;
    principal?: string;
  }): Promise<void> {
    // A task can name someone who is not an agent; there is nobody to keep the note for (INV-1542).
    if (this.deps.registry.tryGet(input.agentId) === undefined) {
      this.log(`no pitfall from ${input.source}: ${input.agentId} is not an agent here`);
      return;
    }
    const guard = this.deps.registry.contextWriteGuard();
    await this.enqueue(input.agentId, () => this.writePitfall(input, guard));
  }

  private async writePitfall(input: {
    agentId: string;
    turnId?: string; conversation?: string;
    source: PitfallSource;
    attempt: string;
    detail: string;
    principal?: string;
  }, guard: () => boolean): Promise<void> {
    try {
      if (!guard()) return;
      const reply = await this.ask(
        input.agentId,
        buildPitfallPrompt({ source: input.source, attempt: input.attempt, detail: input.detail }),
        input.principal, undefined, { purpose: "pitfall", turnId: input.turnId, conversation: input.conversation }
      );
      const record = parsePitfall(reply, input.source);
      if (record === undefined || !guard()) return;
      this.deps.registry.appendMemoryRecords(input.agentId, [record]);
      this.log(`kept a pitfall from ${input.source}: ${record.text.slice(0, 80)}`);
    } catch (error) {
      this.log(
        `could not distil a pitfall: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Records an exchange, and runs extraction when the batch is full.
   *
   * Awaitable so a test can drive it, but callers are expected not to: the turn is over and nothing
   * downstream depends on this finishing.
   */
  async record(exchange: Exchange): Promise<void> {
    if (exchange.conversation && isRoutineConversation(exchange.conversation)) return;
    if (EXTRACT_EVERY <= 0) return;
    // Already covered by a compaction flush: batching it again would extract it twice.
    if (this.behindWatermark(exchange.agentId, exchange.conversation, exchange.at)) return;
    if (exchange.external === true) {
      this.log(`not extracting from an exchange that read outside content (${exchange.ref ?? exchange.conversation ?? "unplaced"})`);
      return;
    }
    const batch = this.pending.get(exchange.agentId) ?? [];
    batch.push({
      text: exchange.text, personWords: exchange.personWords,
      principal: exchange.principal,
      ref: exchange.ref,
      conversation: exchange.conversation,
      at: exchange.at,
      guard: this.deps.registry.contextWriteGuard(),
    });
    this.pending.set(exchange.agentId, batch);
    if (batch.length < EXTRACT_EVERY) return;

    this.pending.set(exchange.agentId, []);
    this.advanceWatermark(exchange.agentId, batch);
    // A batch is per agent, so it can span conversations and epochs. Requiring every
    // member's guard threw the whole batch away once any member's conversation moved to a
    // new context — after the watermark had passed every member, so the live ones were then
    // never extracted by anyone (INV-1214). Now a member already stale when extraction
    // starts is left out of the prompt entirely (it cannot hitchhike, INV-672), and one that
    // goes stale during the model call loses only the records citing it; an uncited record
    // could be from it, so it goes too.
    const run = () => this.enqueue(exchange.agentId, () => {
      const members = batch.filter(item => item.guard());
      const dropped = batch.length - members.length;
      if (dropped > 0) this.log(`left ${dropped} exchange${dropped === 1 ? "" : "s"} from a conversation now in a new context out of extraction`);
      if (members.length === 0) return Promise.resolve();
      const keep = (record: MemoryRecord): boolean => {
        const stale = members.filter(item => !item.guard());
        if (stale.length === 0) return true;
        if (record.from === undefined || record.from.length === 0) return false;
        const staleRefs = new Set(stale.map(item => item.ref).filter((ref): ref is string => ref !== undefined));
        return !record.from.some(ref => staleRefs.has(ref));
      };
      return this.extract(
        exchange.agentId,
        members.map(item => item.text),
        payerOf(members.map(item => item.principal)),
        members.map(item => item.ref),
        () => members.some(item => item.guard()),
        { said: members.map(item => item.personWords), keep, episodeGuard: () => members.every(item => item.guard()) }
      );
    });
    // The guards were captured per member; the scope this call runs in is only the last
    // member's, so the write runs outside it.
    await (this.deps.registry.withoutContext?.(run) ?? run());
  }

  /**
   * Extracts from the entries a summary is about to replace, now, ahead of the batch
   * (INV-778).
   *
   * The batch waits for three exchanges; a compaction does not wait for anything. Only
   * the entries past the watermark go: what a batch already extracted is not extracted
   * again, and what this flush covers is taken out of the pending queue so the next batch
   * does not repeat it. Each exchange is cited by its own place in the transcript, the way
   * a batch is. The extractor is told state changes come first, because a summary keeps
   * a fact and loses that it stopped being true.
   *
   * Never throws and never blocks compaction: the caller does not await it, and a flush
   * that fails or hangs past `FLUSH_TIMEOUT_MS` is one logged line.
   */
  async flush(agentId: string, conversation: string, entries: readonly HistoryEntry[]): Promise<void> {
    if (isRoutineConversation(conversation)) return;
    if (EXTRACT_EVERY <= 0) return;
    const watermark = this.extractedThrough.get(watermarkKey(agentId, conversation));
    const fresh = entries.filter(entry => {
      const at = (entry as { at?: string }).at;
      return at === undefined || watermark === undefined || at > watermark;
    });
    const exchanges = exchangesOf(fresh, conversation, this.deps.externalTool ?? readsExternalContent);
    if (exchanges.length === 0) return;
    const skipped = entries.length - fresh.length;
    this.log(
      `flushing ${exchanges.length} exchange${exchanges.length === 1 ? "" : "s"} to memory before they are summarised` +
        (skipped > 0 ? ` (${skipped} entr${skipped === 1 ? "y" : "ies"} already extracted)` : "")
    );
    // Marked as extracted before the model answers, so a batch that fills meanwhile does
    // not take the same exchanges; the pending queue is trimmed for the same reason.
    const through = exchanges[exchanges.length - 1]!.at;
    this.extractedThrough.set(watermarkKey(agentId, conversation), through);
    this.pending.set(
      agentId,
      (this.pending.get(agentId) ?? []).filter(item => !this.behindWatermark(agentId, item.conversation, item.at))
    );
    const contextGuard = this.deps.registry.contextWriteGuard();
    await this.enqueue(agentId, async () => {
      let timer: NodeJS.Timeout | undefined;
      const limit = this.deps.flushTimeoutMs ?? FLUSH_TIMEOUT_MS;
      const timeout = new Promise<"timeout">(resolve => {
        timer = setTimeout(() => resolve("timeout"), limit);
      });
      // The timeout releases the write chain; it does not stop the model call. Whatever that call
      // returns later must find its flush already over (INV-799): the guard is checked before every
      // write and before the episode state moves, so a late answer appends nothing, advances nothing
      // and leaves the condense counters to the flushes that came after it. Without this, a late
      // "OLD understanding" landed on top of the "NEW correction" the next flush had already kept.
      let live = true;
      const guard = () => live && contextGuard();
      try {
        const extraction = this.extract(agentId, exchanges.map(item => item.text), undefined, exchanges.map(item => item.ref), guard, { said: exchanges.map(item => item.personWords), stateChangesFirst: true });
        const outcome = await Promise.race([extraction, timeout]);
        if (outcome === "timeout") {
          live = false;
          this.log(`pre-compaction memory flush timed out after ${limit}ms; the summary stands`);
          // Said once when it does come back, and never left as an unhandled rejection.
          extraction.then(
            () => this.log(`a pre-compaction memory flush answered ${limit}ms+ late; its result was discarded`),
            () => {}
          );
        }
      } catch (error) {
        this.log(`pre-compaction memory flush failed (${error instanceof Error ? error.message : String(error)}); the summary stands`);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    });
  }

  private behindWatermark(agentId: string, conversation: string | undefined, at: string | undefined): boolean {
    if (conversation === undefined || at === undefined) return false;
    const watermark = this.extractedThrough.get(watermarkKey(agentId, conversation));
    return watermark !== undefined && at <= watermark;
  }

  private advanceWatermark(agentId: string, batch: readonly PendingExchange[]): void {
    for (const item of batch) {
      if (item.conversation === undefined || item.at === undefined) continue;
      const key = watermarkKey(agentId, item.conversation);
      const current = this.extractedThrough.get(key);
      if (current === undefined || item.at > current) this.extractedThrough.set(key, item.at);
    }
  }

  /** Resolves once every memory write queued so far for the agent has landed or failed. For tests and shutdown. */
  settle(agentId: string): Promise<void> {
    return this.writeChains.get(agentId) ?? Promise.resolve();
  }

  /** Appends work to the agent's write chain. A failed link never breaks the chain. */
  private enqueue(agentId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.writeChains.get(agentId) ?? Promise.resolve();
    const next = previous.then(work, work);
    // The stored link swallows, so one failure cannot poison every later batch;
    // the returned one does not, so a caller that awaits still sees its own error.
    this.writeChains.set(agentId, next.catch(() => {}));
    return next;
  }

  private async extract(
    agentId: string,
    exchanges: readonly string[],
    principal?: string,
    refs: readonly (string | undefined)[] = [],
    guard: () => boolean = () => true,
    options: {
      said?: readonly (string | undefined)[];
      stateChangesFirst?: boolean;
      /** Per record, after the model answers: false drops it (INV-1214). */
      keep?: (record: MemoryRecord) => boolean;
      /** What an episode built from these exchanges must still satisfy; defaults to `guard`. */
      episodeGuard?: () => boolean;
    } = {}
  ): Promise<void> {
    if (!guard()) return;
    // Citable only when every exchange has a place: a numbering with holes would cite a place
    // that means nothing, and a wrong source is worse than none.
    const citable = refs.length === exchanges.length && refs.every(ref => ref !== undefined)
      ? (refs as string[])
      : [];
    const combined = exchanges.join("\n\n---\n\n");
    const known = this.deps.registry.readMemoryRecords(agentId);
    const live = dedupe(known);
    // The remembered lines this conversation could plausibly confirm or correct, numbered for the
    // extractor; a target outside them is not accepted (INV-733). The live view, not the ledger:
    // a withdrawn or held line is nothing to confirm. Relevance is lexical, and "我住在上海" shares
    // no word with "they live in Beijing" — so the slots relevance leaves are filled with the
    // strongest lines, and a small memory is offered whole.
    const related = selectRelevant(combined, live, RELEVANT_LIMIT);
    const now = Date.now();
    const strongest = live.filter(record => !related.includes(record)).sort((a, b) => scoreOf(b, now) - scoreOf(a, now));
    const candidates = [...related, ...strongest].slice(0, RELEVANT_LIMIT);

    let items: ReturnType<typeof parseExtraction>["items"];
    try {
      const reply = await this.ask(agentId, buildExtractionPrompt(combined, candidates, options), principal);
      const parsed = parseExtraction(reply, { candidates, said: options.said ?? [], refs: citable, live });
      items = parsed.items;
      const lost = describeDrops(parsed.dropped);
      if (lost !== undefined) this.log(`extraction dropped ${lost}`);
      // A credential is refused by kind, and only by kind — the line itself is what must not be
      // written anywhere (INV-740).
      const leaked = reply.split("\n").map(line => credentialIn(line)).filter((kind): kind is string => kind !== undefined);
      if (leaked.length > 0) this.log(`dropped ${leaked.length} extracted line(s) that looked like a credential (${[...new Set(leaked)].join(", ")})`);
    } catch (error) {
      // Swallowed on purpose, and said once. The turn already succeeded; a failure to take notes is
      // not a failure the person needs to see, and retrying would spend money on the same guess.
      this.log(
        `could not extract memories: ${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }

    if (!guard()) return;
    if (options.keep !== undefined) {
      const keep = options.keep;
      const kept = items.filter(item => keep({ at: "", kind: "note", text: item.text, ...(item.from !== undefined ? { from: item.from } : {}) }));
      if (kept.length < items.length) {
        this.log(`dropped ${items.length - kept.length} extracted memor${items.length - kept.length === 1 ? "y" : "ies"} from a conversation that moved to a new context mid-extraction`);
      }
      items = kept;
    }
    const { creates, confirms, corrections } = recordsOfExtraction(items, new Date());
    // The guard, then the judge (INV-1333), for every new line — a correction's too: a candidate is
    // refused for what it carries, held for what it is. A confirm writes no new words.
    const held = this.deps.heldValues?.();
    const fresh = [...creates, ...corrections.map(correction => correction.record)].filter(record => {
      const refused = guardMemoryCandidate(record.text, { ...(held !== undefined ? { held } : {}), spoken: combined });
      if (refused !== undefined) this.log(`refused an extracted memory: ${refused.reason}`);
      return refused === undefined;
    });
    if (fresh.length > 0 || confirms.length > 0) {
      const targets = new Map(items.flatMap(item => item.op === "correct" && item.target ? [[item.text, item.target] as const] : []));
      const judged = fresh.length > 0 ? await this.judge(agentId, combined, fresh, live, targets, principal) : dispose([], [], live);
      if (!guard()) return;
      for (const line of judged.log) this.log(`memory judge: ${line}`);
      // The offered note must still be the same live version when the judge returns.
      // A deliberate fact, deleted line or newer correction cannot be replaced.
      const current = new Map(dedupe(this.deps.registry.readMemoryRecords(agentId)).map(record => [dedupeKey(record.text), record]));
      const unchanged = (target: MemoryRecord) => JSON.stringify(current.get(dedupeKey(target.text))) === JSON.stringify(target);
      const withdrawn = new Set<string>();
      judged.keep = judged.keep.filter(record => {
        const target = targets.get(record.text);
        if (!target) return !current.has(dedupeKey(record.text));
        const key = dedupeKey(target.text);
        if (target.kind !== "note" || !unchanged(target) || withdrawn.has(key) || current.has(dedupeKey(record.text))) {
          judged.held.push({ ...record, held: { question: "contradicts", confidence: 0 } });
          return false;
        }
        withdrawn.add(key);
        return true;
      });
      const keptTexts = new Set(judged.keep.map(record => record.text));
      const retractions = corrections.filter(correction => keptTexts.has(correction.record.text)).map(correction => correction.retraction);
      const confirmed = [...confirms, ...judged.refreshed].filter(record => {
        const key = dedupeKey(record.text);
        const target = live.find(line => line.text === record.text);
        return target?.kind === "note" && !withdrawn.has(key) && unchanged(target);
      });
      const writes = [...retractions, ...judged.keep, ...confirmed, ...judged.held];
      if (writes.length > 0) this.deps.registry.appendMemoryRecords(agentId, writes);
      if (judged.keep.length > 0) this.deps.onKept?.(agentId, judged.keep, principal);
      const also = [
        ...(judged.held.length > 0 ? [`held ${judged.held.length} for a person`] : []),
        ...(confirmed.length > 0 ? [`confirmed ${confirmed.length}`] : []),
        ...(retractions.length > 0 ? [`corrected ${retractions.length}`] : []),
      ];
      this.log(`kept ${judged.keep.length} memor${judged.keep.length === 1 ? "y" : "ies"} from ${exchanges.length} exchanges${also.map(part => `, ${part}`).join("")}`);
    }

    // Whether or not anything was extracted, the exchanges count toward an episode: a stretch of
    // work that produced no individual facts still happened, and that is what an episode is for.
    const seen = this.extractions.get(agentId) ?? [];
    seen.push(combined);
    const seenPayers = this.extractionPayers.get(agentId) ?? [];
    seenPayers.push(principal);
    const seenRefs = this.extractionRefs.get(agentId) ?? [];
    seenRefs.push(...citable);
    const seenGuards = this.extractionGuards.get(agentId) ?? [];
    seenGuards.push(options.episodeGuard ?? guard);
    if (seen.length < EPISODE_EVERY) {
      this.extractions.set(agentId, seen);
      this.extractionPayers.set(agentId, seenPayers);
      this.extractionRefs.set(agentId, seenRefs);
      this.extractionGuards.set(agentId, seenGuards);
      return;
    }
    this.extractions.set(agentId, []);
    this.extractionPayers.set(agentId, []);
    this.extractionRefs.set(agentId, []);
    this.extractionGuards.set(agentId, []);
    await this.condense(agentId, seen, payerOf(seenPayers), seenRefs, () => seenGuards.every(check => check()));
  }

  private async condense(
    agentId: string,
    exchanges: readonly string[],
    principal?: string,
    refs: readonly string[] = [],
    guard: () => boolean = () => true
  ): Promise<void> {
    try {
      if (!guard()) return;
      const reply = await this.ask(agentId, buildEpisodePrompt(exchanges), principal);
      const episode = parseEpisode(reply, new Date(), refs);
      if (episode !== undefined && guard()) {
        this.deps.registry.appendMemoryRecords(agentId, [episode]);
        this.log(`condensed ${exchanges.length} batches into an episode`);
      }
    } catch (error) {
      this.log(
        `could not write an episode: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    // Whether or not the episode was worth writing, the stretch of work it stood for
    // counts toward the tidy: the file aged either way.
    if (MAINTAIN_EVERY <= 0 || !guard()) return;
    const count = (this.episodesSinceMaintenance.get(agentId) ?? 0) + 1;
    if (count < MAINTAIN_EVERY) {
      this.episodesSinceMaintenance.set(agentId, count);
      return;
    }
    this.episodesSinceMaintenance.set(agentId, 0);
    await this.maintain(agentId, { principal, guard });
  }

  /**
   * The memory maintenance pass (INV-781): propose, verify, apply.
   *
   * Runs on the agent's write chain like every other memory write, so a batch cannot
   * land between the snapshot and the apply — and the verify step re-reads the live view
   * anyway, refusing any proposal whose version has moved. Public so a test and an
   * operator can run it on demand; `condense` runs it on its own cadence. The plan is
   * returned so a caller can see what was and was not applied, and why.
   */
  async maintain(
    agentId: string,
    options: { principal?: string; guard?: () => boolean; dryRun?: boolean; now?: Date } = {}
  ): Promise<MaintenancePlan | undefined> {
    const guard = options.guard ?? this.deps.registry.contextWriteGuard();
    const dryRun = options.dryRun ?? MAINTAIN_DRY_RUN;
    const now = options.now ?? new Date();
    try {
      if (!guard()) return undefined;
      const candidates = snapshotForMaintenance(this.deps.registry.readMemoryRecords(agentId));
      if (candidates.length < 2) return undefined;
      // The box's and the organisation's items, read only, admitted for the agent and the person as a turn would read them (INV-1732).
      const reference = this.deps.conflicts === undefined ? [] : referenceForMaintenance(candidates, {
        box: recallable(this.deps.registry.readSharedMemory(agentId, options.principal)),
        org: this.deps.orgKnowledge?.recalledFor(agentId, options.principal) ?? [],
      });
      const reply = await this.ask(agentId, buildMaintenancePrompt(candidates, now, reference), options.principal, 2048);
      const parsed = parseMaintenanceProposals(reply);
      if (!guard()) return undefined;
      // The live view is read again here, after the model answered: what the verify step
      // compares versions against is what is on disk now, not what the snapshot saw.
      const plan = verifyMaintenanceProposals(parsed.proposals, candidates, this.deps.registry.readMemoryRecords(agentId), { now, reference, holder: agentId });
      plan.dropped.unshift(...parsed.dropped);
      for (const { proposal, why } of plan.dropped) {
        this.log(`maintenance dropped ${proposal.op ?? "a proposal"}${proposal.ids !== undefined ? ` of ${proposal.ids.join(",")}` : ""}: ${why}`);
      }
      const records = recordsOfPlan(plan);
      const summary = plan.changes.map(change => change.proposal.op).join(", ");
      const across = plan.conflicts.length + plan.supersessions.length;
      if (across > 0 && dryRun) this.log(`maintenance dry run: would record ${plan.conflicts.length} disagreement(s) and propose ${plan.supersessions.length} supersession(s); nothing written`);
      else if (across > 0 && this.deps.conflicts !== undefined) {
        const written = recordAcrossLayers(plan, { agentId, conflicts: this.deps.conflicts, ...(this.deps.orgKnowledge !== undefined ? { orgKnowledge: this.deps.orgKnowledge } : {}), now, log: line => this.log(line) });
        this.log(`maintenance recorded ${written.pairs} disagreement(s) across layers and proposed ${written.proposals} supersession(s) for review`);
      }
      if (records.length === 0) {
        this.log(`maintenance pass over ${candidates.length} memories found nothing to change`);
        return plan;
      }
      if (dryRun) {
        this.log(`maintenance dry run: would apply ${plan.changes.length} change(s) (${summary}) as ${records.length} record(s); nothing written`);
        return plan;
      }
      this.deps.registry.appendMemoryRecords(agentId, records);
      this.log(`maintenance applied ${plan.changes.length} change(s) (${summary}) over ${candidates.length} memories`);
      return plan;
    } catch (error) {
      this.log(`maintenance pass failed: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** One plain, tool-free call on the cheap profile. */
  /**
   * The four questions, then what becomes of each candidate. A judge that cannot answer holds
   * everything it was asked about: a candidate nobody judged is not a candidate anybody cleared.
   */
  private async judge(agentId: string, conversation: string, candidates: MemoryRecord[], known: readonly MemoryRecord[], targets: ReadonlyMap<string, MemoryRecord>, principal?: string): Promise<ReturnType<typeof dispose>> {
    const own = this.deps.judge ?? modelJudge(prompt => this.ask(agentId, prompt, principal, 2048));
    const input = { conversation, candidates: candidates.map(record => record.text), known: known.map(record => record.text) };
    try {
      const { value: verdicts, by } = await switchedBy("memory_judge", {
        own: () => own(input), jev: ask => jevJudge(ask)(input), summary: verdictsSummary,
        provenance: { read: ["the candidate", "known memories", "the conversation"], judged: value => judgedItems(input.candidates, value) },
      }, this.deps.jev);
      const named = by.path === "jev" ? by : { path: "own" as const, model: this.deps.judge === undefined ? this.deps.provider.model : "injected", version: memoryJudgePromptVersion() };
      const at = new Date().toISOString();
      // judgedItems gives each candidate's questions in JUDGE_QUESTIONS order, so the nth item is candidate n/4's question n%4.
      judgedItems(input.candidates, verdicts).forEach((item, n) => {
        const confidence = verdicts[Math.floor(n / JUDGE_QUESTIONS.length)]![JUDGE_QUESTIONS[n % JUDGE_QUESTIONS.length]!].confidence;
        this.deps.judges?.record({ at, agent: agentId, ...provenanceOf(item.question, named, item.digest), judged: item.verdict, confidence });
      });
      const judge = by.path === "jev" ? "jev" as const : "memory-judge" as const;
      return dispose(candidates, verdicts, known, new Date(), question => this.deps.judges?.handsBack(judge, `memory-judge:${question}`) === true, targets);
    } catch (error) {
      this.log(`the memory judge did not answer (${error instanceof Error ? error.message : String(error)}); holding ${candidates.length} candidate(s)`);
      return dispose(candidates, [], known);
    }
  }

  private async ask(
    agentId: string, prompt: string, principal?: string, maxTokens = 1024,
    origin?: { purpose: "pitfall"; turnId?: string; conversation?: string }): Promise<string> {
    const { turnId, conversation } = origin ?? {};
    const request = () => this.deps.client.messages.create({
      model: this.deps.provider.model,
      // Small: three lines of memory or six sentences of episode. A cap this tight is also a guard
      // against an extractor that decides to narrate. Maintenance asks for twice that: a JSON
      // list of ten proposals with their text does not fit in one thousand tokens.
      max_tokens: Math.min(maxTokens, this.deps.provider.maxTokens), ...effortConfig(this.deps.provider, "memory"),
      messages: [{ role: "user", content: prompt }],
    });
    const response = origin && conversation
      ? await observeAside({ calls: this.deps.usage?.calls, agentId, conversation, turnId }, origin.purpose, this.deps.provider, request)
      : await request();
    this.deps.usage?.recordAside({
      kind: "memory", turnId, conversation,
      agentId,
      agentName: this.deps.registry.tryGet(agentId)?.profile.name ?? agentId,
      provider: this.deps.provider.label,
      model: this.deps.provider.model,
      usage: response.usage,
      ...(principal !== undefined ? { principal } : {}),
    });
    return response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map(block => block.text)
      .join("\n");
  }
}

/**
 * How the extractor is shown what opened a turn (INV-829). Only a person's own words are headed
 * `They said`: a routine's prompt, an audit, a cue, a job notice and a teammate's wake all open a turn
 * in the same shape, and headed as the person's they came back as "what they prefer".
 */
export const THEY_SAID = "They said";
export const NOT_THE_PERSON = "The host or a teammate wrote this, not a person";

/**
 * The text an exchange contributes, trimmed.
 *
 * What opened the turn and what the agent concluded — not the tool traffic in between. Extraction is
 * looking for durable preferences and decisions, and a page of shell output is where it goes to
 * hallucinate a fact about a filename. `by` is who wrote what opened it; the caller knows, the text does not.
 */
export function summariseExchange(inbound: string, outbound: string, by: "person" | "host", limit = 4_000): Pick<Exchange, "text" | "personWords"> {
  const trim = (text: string) => {
    const clean = text.trim().replace(/\s+\n/g, "\n");
    return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
  };
  const opening = trim(inbound);
  const text = (by === "person" ? THEY_SAID : NOT_THE_PERSON) + ": " + opening + "\n\nYou replied: " + trim(outbound);
  return by === "person" ? { text, personWords: inbound.trim().slice(0, limit) } : { text };
}

function watermarkKey(agentId: string, conversation: string): string {
  return `${agentId}\u0000${conversation}`;
}

/**
 * The entries a summary will replace, regrouped as the exchanges the extractor reads
 * (INV-778): what opened a turn and what the agent said back until the next one opened.
 * Tool traffic is left out for the reason `summariseExchange` gives; text the agent
 * wrote alongside a tool call is kept, because that is where it says what it decided.
 * Each exchange cites its own place, so a record kept from it can be checked against
 * what was said — the provenance a batch-extracted record carries.
 */
export function exchangesOf(
  entries: readonly HistoryEntry[],
  conversation: string,
  external: (tool: string) => boolean = readsExternalContent
): { text: string; ref: string; at: string; personWords?: string }[] {
  // Grouped first and rendered after, only for the exchanges shown (INV-1566): rendering every entry
  // of a 36k-entry record to keep the last 30 made ~200 MB of strings per flush.
  const lineOf = (entry: HistoryEntry): string | undefined => {
    // Whose words a user entry holds is `personAuthoredText`'s call, not the role's: the role is only what opens a turn.
    if (!("kind" in entry)) {
      if (entry.role !== "user") return "You replied: " + entry.text.trim();
      const own = personAuthoredText(entry);
      return own === undefined ? NOT_THE_PERSON + ": " + entry.text.trim() : THEY_SAID + ": " + own.trim();
    }
    if (entry.kind !== "blocks") return undefined;
    const said = entry.blocks
      .filter((block): block is { type: "text"; text: string } => (block as { type?: string }).type === "text")
      .map(block => block.text.trim())
      .filter(text => text !== "")
      .join("\n");
    return said !== "" ? `You replied: ${said}` : undefined;
  };
  // Whether an entry contributes a line, without building it: a plain entry always does (its prefix is not
  // blank); a blocks entry does when one of its text blocks is not blank.
  const hasLine = (entry: HistoryEntry): boolean =>
    !("kind" in entry) || (entry.kind === "blocks" && entry.blocks.some(block => (block as { type?: string }).type === "text" && (block as { text: string }).text.trim() !== ""));
  const groups: { entries: HistoryEntry[]; first: string; last: string; external: boolean }[] = [];
  for (const entry of entries) {
    const at = (entry as { at?: string }).at ?? "";
    // An exchange that read outside content is dropped whole (INV-894); the tool call
    // itself is not a line, so it is noted on the exchange it belongs to.
    const readsOutside = touchesExternalContent([entry], external);
    if (readsOutside) {
      const current = groups[groups.length - 1];
      if (current !== undefined) current.external = true;
      else groups.push({ entries: [], first: at, last: at, external: true });
    }
    if (!hasLine(entry)) continue;
    const opensExchange = !("kind" in entry) && entry.role === "user";
    const current = groups[groups.length - 1];
    if (opensExchange || current === undefined) groups.push({ entries: [entry], first: at, last: at, external: readsOutside });
    else {
      current.entries.push(entry);
      if (at > current.last) current.last = at;
    }
  }
  const kept = groups.filter(group => !group.external && group.entries.length > 0);
  const share = Math.max(400, Math.min(FLUSH_EXCHANGE_CHARS, Math.floor(FLUSH_CHAR_CAP / Math.max(1, kept.length))));
  // The cap is the total (INV-1565): the 400-character floor let 36k exchanges of a 30 MB record
  // become a 14 MB prompt. Past what fits, the most recent are the ones shown.
  return kept.slice(-Math.max(1, Math.floor(FLUSH_CHAR_CAP / share))).map(group => {
    const joined = group.entries.map(entry => lineOf(entry)!).join("\n\n");
    const text = joined.length > share ? `${joined.slice(0, share)}…` : joined;
    const when = group.first === "" ? new Date() : new Date(group.first);
    const personWords = personAuthoredText(group.entries[0]!)?.trim().slice(0, share);
    return { text, personWords, ref: memoryRef(conversation, Number.isNaN(when.getTime()) ? new Date() : when), at: group.last };
  });
}
