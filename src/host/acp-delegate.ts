/**
 * Delegate as a session (INV-1234, docs/81): the host side of an engine kept alive in the box.
 *
 * The one-shot Delegate starts a job and reads its report when it ends. A session is the
 * same contract — a pending-work record per brief, the engine's own word for the outcome,
 * the same note to the agent — over a different wire: boxd holds the engine's ACP process
 * (boxd/acp-service.ts) and this file watches its events. What the watching does:
 *
 *   - the engine's answer to the prompt settles the brief: `end_turn` is done, `cancelled`
 *     is aborted, an error is failed; the process exiting with the brief open is failed;
 *   - the engine's `session/request_permission` is a question for the policy gate, answered
 *     `allow-once` or `deny` and never `allow-always` — a standing grant inside an engine is a
 *     grant the host cannot see; nobody answering in time ends the turn with `session/cancel`,
 *     because the engine would otherwise hold it open forever (measured);
 *   - a steer is the engine's own steer, with this host's idempotency key; `steered` means
 *     delivered, not adopted, and is recorded as exactly that;
 *   - after a restart, a session is loaded with the engine session id and cwd stored on the
 *     brief's record, in that cwd only; anything else is a definite failure, never a retry.
 *
 * Metering is not here: the engine's model traffic goes through the relay, whose rows are
 * the bill (model-relay.ts). `usage_update` from the engine is context occupancy, not tokens.
 */
import { delegationIn } from "../agents/work-attention.ts";
import { cleanupBox } from "./work-executor.ts";
import type {StopResource} from "../agents/work-attention.ts";
import { createHash } from "node:crypto";
import type { BoxClient } from "../box/client.ts";
import type { AcpEvent } from "../protocol/index.ts";
import { judgeWithReport } from "./delegate-report.ts";
import { awaitDelegatedConsent } from "./delegated-consent.ts";
import { delegateEndedNote, readReportFile, recordedReportFile } from "./engine-report.ts";
import type { PendingWork } from "./pending-work.ts";
import type { PolicyGate } from "./policy.ts";
import { describeWorktree, worktreeState } from "./worktree-state.ts";
import { askedInRoutine } from "./policy-describe.ts";

export type AcpBox = Pick<BoxClient, "acpOpen" | "acpSend" | "acpReply" | "acpEvents" | "acpClose" | "acpSessions"> & Partial<Pick<BoxClient, "exec" | "readFile">>;

type Scope = import("./child-scope.ts").ChildScope;
export interface AcpDelegateDeps {
  current?: (agent: string, scope: Scope) => boolean;
  returnFor?: (agentId:string,conversation:string,workId:string,delegation?:string) => import("../agents/work-attention.ts").WorkReturn | undefined;
  cancelledResource?: (workId:string,resource:StopResource)=>void;
  isCancelled?: (workId: string) => boolean;
  pendingWork?: PendingWork;
  policy?: PolicyGate;
  /** The note to the agent that delegated, in the conversation it delegated from. */
  deliver: (agentId: string, text: string, conversation: string, workId?: string, scope?: Scope) => void;
  onClose?: (jobId: string) => void;
  log?: (line: string) => void;
  now?: () => number;
  /** How long one events poll waits in the box before answering empty. */
  eventsTimeoutMs?: number;
  /** Consent waiting, overridable for tests. */
  consentPollMs?: number;
  consentWaitMs?: number;
  /** How long the engine has to confirm a cancel before the host ends the session itself (INV-1310). */
  cancelGraceMs?: number;
}

/**
 * The engine's time to answer `session/cancel` (INV-1310). A cancel is a notification: nothing
 * comes back for it but the prompt's own response, `stopReason: cancelled`. An engine that never
 * sends that would leave the brief in flight for ever with nobody collecting it, which is the
 * the failure we have seen in another hub (the caller gives up, the target keeps working). So the host waits this
 * long, then settles the brief as aborted by its own hand and closes the session.
 */
export const CANCEL_GRACE_MS = 15_000;

/** What the record of a brief carries for a session, beside `engine` (pending-work `data`). */
export interface SessionData {
  scope?: Scope;
  mode: "session";
  engineSessionId: string;
  cwd: string;
  /** The id of the `session/prompt` request whose response settles this brief. */
  promptRpcId: number;
  /** Where the engine was told to leave its report (box-paths.ts); absent in a record from before it was kept. */
  report?: string;
}

interface BriefOwner {
  scope?: Scope;
  workId?: string;
  authorized?: () => boolean;
}

type BriefInput = BriefOwner & { engine: string; turnId?: string; box?: AcpBox };

interface Watch {
  jobId: string;
  agentId: string;
  agentName: string;
  conversation: string;
  box: AcpBox;
  engineSessionId: string;
  cwd: string;
  report: string;
  /** The brief in flight, if any: its prompt's rpc id and what the engine has said so far. */
  inFlight?: BriefOwner & { promptRpcId: number; brief: string; text: string };
  since: number;
  stopped: boolean;
  closing?: Promise<void>;
  admitting?: Promise<void>;
}

export interface StartInput extends BriefOwner {
  box: AcpBox;
  agentId: string;
  agentName: string;
  conversation: string;
  engine: string;
  /** The command that runs the engine's ACP surface in the box (preset.acp.command). */
  command: string;
  cwd: string;
  env: Record<string, string>;
  prompt: string;
  /** The report file the prompt names (box-paths.ts). */
  report: string;
  turnId?: string;
  call?: string;
  display?: number;
}

export class AcpDelegates {
  private readonly watches = new Map<string, Watch>();

  constructor(private readonly deps: AcpDelegateDeps) {}

  /** The sessions this host is watching, for the tool's own list. */
  list(): { jobId: string; agentId: string; engineSessionId: string; cwd: string; busy: boolean }[] {
    return [...this.watches.values()].map(w => ({ jobId: w.jobId, agentId: w.agentId, engineSessionId: w.engineSessionId, cwd: w.cwd, busy: w.inFlight !== undefined }));
  }

  get(jobId: string): Watch | undefined {
    return this.watches.get(jobId);
  }

  /** Stops watching everything without touching the engines: what a host does on its way out. The records stay, for reattach. */
  stop(): void {
    for (const watch of this.watches.values()) watch.stopped = true;
    for (const id of this.watches.keys()) this.deps.onClose?.(id);
    this.watches.clear();
  }

  /**
   * Opens the engine, records the brief, sends it, and starts watching. The record is written
   * after the open so it carries the engine's session id from the start; a record that cannot
   * be written closes the session again, because a brief nobody can settle must not run.
   */
  async start(input: StartInput, jobId: string): Promise<{ jobId: string; engineSessionId: string; logPath: string }> {
    if (this.stale(input.agentId, input)) throw new Error("Work cancelled");
    // Persist the client-chosen session id before dispatch: a lost response is outcome unknown.
    const opening=this.deps.pendingWork?.prepare({kind:"delegate",agentId:input.agentId,parent:input.conversation,child:jobId,workId:input.workId,brief:`${input.engine}: opening session`,
      data:{scope:input.scope,mode:"opening-session",engine:input.engine,cwd:input.cwd}});
    const opened = await input.box.acpOpen({
      session_id: jobId,
      command: input.command,
      cwd: input.cwd,
      env: input.env,
      ...(input.display !== undefined ? { display: input.display } : {}),
      ...(input.call !== undefined ? { call: input.call } : {}),
      actor: `agent:${input.agentId}`,
    });
    if(opening)this.deps.pendingWork?.admitted(opening,undefined);
    if (this.stale(input.agentId, input)) {
      const resource:StopResource={kind:"delegate",id:opening ?? jobId,agentId:input.agentId,state:"unconfirmed",detail:"Session opened after cancellation"};
      if (input.workId) this.deps.cancelledResource?.(input.workId,resource);
      try{
        const raw=cleanupBox(input.box);await raw.acpClose({session_id:jobId});
        const running=(await raw.acpSessions()).sessions.some(row=>row.session_id===jobId && row.running);
        if (input.workId) this.deps.cancelledResource?.(input.workId,{...resource,state:running?"requested":"confirmed"});
        if(!running && opening)this.deps.pendingWork?.dropped(opening,"cancelled");
      }catch{/* retain the durable unconfirmed session for recovery */}
      throw new Error("Work cancelled while the session opened");
    }
    const watch: Watch = {
      jobId,
      agentId: input.agentId,
      agentName: input.agentName,
      conversation: input.conversation,
      box: input.box,
      engineSessionId: opened.engine_session_id,
      cwd: input.cwd,
      report: input.report,
      since: 0,
      stopped: false,
    };
    this.watches.set(jobId, watch);
    try {
      await this.brief(watch, input.prompt, input, opening);
      if(opening)this.deps.pendingWork?.dropped(opening,"unrecorded");
    } catch (error) {
      this.watches.delete(jobId);
      await cleanupBox(input.box).acpClose({ session_id: jobId }).catch(() => undefined);
      throw error;
    }
    void this.loop(watch);
    return { jobId, engineSessionId: opened.engine_session_id, logPath: opened.log_path };
  }

  /** The relay lives with the engine but only a current brief can spend on it. */
  canRelay(jobId: string): boolean {
    const watch = this.watches.get(jobId);
    return !!watch?.inFlight && !watch.stopped && !watch.closing && !this.stale(watch.agentId, watch.inFlight);
  }

  private stale(agent: string, info: BriefOwner) {
    if (info.authorized?.() === false) return true;
    return !!(info.workId && this.deps.isCancelled?.(info.workId)) || !!(info.scope && !this.deps.current?.(agent, info.scope));
  }
  async continueWith(jobId: string, prompt: string, extra: BriefInput): Promise<void> {
    const watch = this.watches.get(jobId);
    if (watch === undefined) throw new Error(`${jobId} is not an open delegate session on this host`);
    if (watch.inFlight !== undefined) throw new Error(`${jobId} is still working on its current brief; steer it, or wait for it to finish`);
    await this.brief(watch, prompt, extra);
  }

  private async brief(watch: Watch, prompt: string, extra: BriefInput, opening?: string): Promise<void> {
    if (watch.closing || watch.stopped) throw new Error(`${watch.jobId} is closing or closed; start a new session for new work`);
    if (this.stale(watch.agentId, extra)) throw new Error("Work cancelled");
    // Reserve ownership before transport yields: cancellation of an older work must
    // see this new brief even while its send acknowledgement is still pending.
    const admission = opening ?? this.deps.pendingWork?.prepare({
      agentId: watch.agentId, kind: "delegate", parent: watch.conversation, child: watch.jobId,
      workId: extra.workId, turnId: extra.turnId, brief: `${extra.engine}: sending ${prompt}`,
      data: { scope: extra.scope, mode: "opening-session", engine: extra.engine, cwd: watch.cwd },
    });
    // The engine persists. The guarded client belongs only to this brief.
    if (extra.box) watch.box = extra.box;
    const reservation = { authorized: extra.authorized, scope: extra.scope, workId: extra.workId, promptRpcId: -1, brief: `${extra.engine}: ${prompt}`, text: "" };
    watch.inFlight = reservation;
    watch.admitting = (async () => {
    const sent = await watch.box.acpSend({
      session_id: watch.jobId,
      method: "session/prompt",
      params: { sessionId: watch.engineSessionId, prompt: [{ type: "text", text: prompt }] },
    });
    if (watch.stopped || watch.closing || watch.inFlight !== reservation) throw new Error("The session closed while admitting the brief");
    const promptRpcId = sent.rpc_id!;
    const data: SessionData & { engine: string } = { scope: extra.scope, engine: extra.engine, mode: "session", engineSessionId: watch.engineSessionId, cwd: watch.cwd, promptRpcId, report: watch.report };
    const id = this.deps.pendingWork?.prepare({
      agentId: watch.agentId,
      kind: "delegate",
      parent: watch.conversation,
      child: watch.jobId,
      brief: `${extra.engine}: ${prompt}`,
      ...(extra.workId !== undefined ? { workId: extra.workId } : {}),
      ...(extra.turnId !== undefined ? { turnId: extra.turnId } : {}),
      data: { ...data },
    });
    if (id !== undefined) this.deps.pendingWork?.admitted(id, undefined);
    if (admission) this.deps.pendingWork?.dropped(admission, "unrecorded");
    reservation.promptRpcId = promptRpcId;
    if (this.stale(watch.agentId, extra)) await this.cancel(watch.jobId);
    })();
    try { await watch.admitting; }
    catch (error) {
      // A failed send can have reached the engine. Close instead of permitting a
      // duplicate brief; if cleanup also fails, the durable admission stays visible.
      if (!watch.stopped) await this.closeWatch(watch, "closed after the brief acknowledgement was lost")
        .catch(() => this.deps.log?.(`acp ${watch.jobId}: brief admission and session close remain unconfirmed`));
      throw error;
    } finally { watch.admitting = undefined; }
  }

  /**
   * The engine's own steer, keyed so a repeat is a repeat. `delivered` is the engine saying it
   * took the text into the running turn. Only the local session record can establish idle.
   * An unconfirmed steer must never start a second brief.
   */
  async steer(jobId: string, text: string): Promise<"delivered" | "duplicate" | "idle"> {
    const watch = this.watches.get(jobId);
    if (watch === undefined) throw new Error(`${jobId} is not an open delegate session on this host`);
    if (watch.stopped || watch.closing || watch.admitting) throw new Error(`${jobId} is changing state. Check the session before steering it.`);
    if (!watch.inFlight) return "idle";
    if (this.stale(watch.agentId, watch.inFlight)) throw new Error("Delegate work ended");
    const key = createHash("sha256").update(`${jobId}\0${watch.inFlight?.promptRpcId ?? 0}\0${text}`).digest("hex").slice(0, 16);
    const sent = await watch.box.acpSend({
      session_id: jobId,
      method: "mcode/session/steer",
      params: { sessionId: watch.engineSessionId, text, clientRequestId: key },
    });
    const answer = await this.answerTo(watch, sent.rpc_id!, 15_000);
    if (answer === undefined) throw new Error(`${jobId} did not answer the steer in time`);
    if (answer.error !== undefined) {
      const message = String((answer.error as { message?: unknown }).message ?? "");
      throw new Error(`${jobId} refused the steer: ${message}`);
    }
    const mode = String((answer.result as { mode?: unknown })?.mode ?? "");
    if (mode === "duplicate") return "duplicate";
    if (mode === "steered") return "delivered";
    throw new Error(`${jobId} did not confirm the steer. Check the session before retrying.`);
  }

  /**
   * `session/cancel`: a notification; the brief settles when the engine answers its prompt with
   * `cancelled`, or, when the engine does not within the grace, as aborted by the host's own hand.
   */
  async cancel(jobId: string): Promise<boolean> {
    const watch = this.watches.get(jobId);
    if (watch === undefined) throw new Error(`${jobId} is not an open delegate session on this host`);
    if (watch.inFlight === undefined) return false;
    await cleanupBox(watch.box).acpSend({ session_id: jobId, method: "session/cancel", params: { sessionId: watch.engineSessionId }, notify: true });
    void this.awaitCancel(watch, "the agent cancelled the brief");
    return true;
  }

  /**
   * Waits the grace for the engine to confirm a cancel already sent. Not awaited by the caller:
   * the confirmation is an event the keeper's loop handles, and holding that loop would hold
   * the very answer this waits for. When the brief is still in flight at the deadline, the
   * host closes the session, then settles it as aborted only after the close succeeds.
   */
  private async awaitCancel(watch: Watch, why: string): Promise<void> {
    const inFlight = watch.inFlight;
    if (inFlight === undefined) return;
    const grace = this.deps.cancelGraceMs ?? CANCEL_GRACE_MS;
    const now = this.deps.now ?? Date.now;
    const deadline = now() + grace;
    while (now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, Math.min(100, grace)));
      // Settled by the engine's own answer, or the session is gone: nothing left to do here.
      if (watch.inFlight !== inFlight || watch.stopped) return;
    }
    this.deps.log?.(`acp ${watch.jobId}: the engine did not confirm the cancel within ${Math.round(grace / 1000)}s; closing the session`);
    try {
      await this.closeWatch(watch, `${why}; the engine did not confirm the cancel within ${Math.round(grace / 1000)}s, so the host closed the session`);
    } catch (error) {
      this.deps.log?.(`acp ${watch.jobId}: closing after cancel was not confirmed (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  /** Ends the engine; a brief still in flight is settled as aborted by the host's own hand. */
  async close(jobId: string, why = "closed by the agent"): Promise<void> {
    const watch = this.watches.get(jobId);
    if (watch === undefined) throw new Error(`${jobId} is not an open delegate session on this host`);
    await this.closeWatch(watch, `the session was ${why} before the engine answered`);
  }

  private async closeWatch(watch: Watch, reason: string): Promise<void> {
    if (watch.stopped) return;
    if (watch.closing) return watch.closing;
    // Keep the poller from interpreting our own close as an engine failure. A failed
    // close retains the watcher and its brief; only a confirmed close settles it.
    watch.closing = (async () => {
      await cleanupBox(watch.box).acpClose({ session_id: watch.jobId });
      watch.stopped = true;
      this.watches.delete(watch.jobId); this.deps.onClose?.(watch.jobId);
      if (watch.inFlight !== undefined) this.settle(watch, "aborted", reason);
    })();
    try { await watch.closing; } finally { watch.closing = undefined; }
  }

  /**
   * After a restart: every brief recorded as a session is looked for in the box. A session
   * still running there is watched again; a detached one is loaded with its stored engine
   * session id in its stored cwd — the brief that was in flight is then unknown, because the
   * engine's answer to it is gone with the old process; a load the engine refuses is failed.
   */
  async reattach(box: AcpBox, items: { recordId?: string; workId?: string; agentId: string; agentName: string; conversation: string; jobId: string; brief: string; data: SessionData & { engine: string } }[]): Promise<void> {
    if (items.length === 0) return;
    let sessions: Awaited<ReturnType<AcpBox["acpSessions"]>>["sessions"];
    try {
      sessions = (await box.acpSessions()).sessions;
    } catch (error) {
      this.deps.log?.(`acp: could not list the box's sessions after restart: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const item of items) {
      if (this.watches.has(item.jobId)) continue;
      const known = sessions.find(s => s.session_id === item.jobId);
      if (this.stale(item.agentId, { workId: item.workId, scope: item.data.scope })) {
        if (known) {
          try {
            const closed = await cleanupBox(box).acpClose({session_id:item.jobId});
            if (closed?.session_id !== item.jobId || closed.running !== false) continue;
          } catch { continue; } // Leave an unconfirmed close for the next recovery.
        }
        if (item.recordId) this.deps.pendingWork?.commit([{id:item.recordId, how:"late", why:"Delegate scope ended before recovery"}]);
        continue;
      }
      const watch: Watch = {
        jobId: item.jobId,
        agentId: item.agentId,
        agentName: item.agentName,
        conversation: item.conversation,
        box,
        engineSessionId: item.data.engineSessionId,
        cwd: item.data.cwd,
        report: recordedReportFile(item.data as unknown as Record<string, unknown>, item.jobId),
        since: 0,
        stopped: false,
        inFlight: { scope: item.data.scope, workId: item.workId, promptRpcId: item.data.promptRpcId, brief: item.brief, text: "" },
      };
      if (known?.running === true) {
        this.watches.set(item.jobId, watch);
        void this.loop(watch);
        continue;
      }
      if (known === undefined) {
        // A rebuilt or updated box (INV-3086: the new default image may not carry this engine) keeps
        // the record and the work tree as they are; nothing is replayed and no other engine takes it.
        this.settle(watch, "failed",
          `the box no longer has this session, and a session is not re-run: its record and the files it changed stay as they are, and no other engine took it over. ` +
          `To go on, give ${item.data.engine} a new brief with Delegate; if the box no longer carries ${item.data.engine}, Delegate offers to install it at its pinned version first`);
        continue;
      }
      // Detached: a record from before the restart. Load it, in its own cwd, with the same command.
      try {
        await box.acpOpen({ session_id: item.jobId, command: known.command, cwd: item.data.cwd, engine_session_id: item.data.engineSessionId, env: {}, actor: `agent:${item.agentId}` });
      } catch (error) {
        this.settle(watch, "failed", `the engine could not load its session after the restart: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      this.watches.set(item.jobId, watch);
      this.settle(watch, "unknown", "the host restarted while the engine was working; its session was loaded again, but its answer to this brief is gone — read the log, then continue the session with a new brief");
      void this.loop(watch);
    }
  }

  /** Every brief the ledger records as a session, grouped by agent, handed to `reattach` with that agent's box. */
  async reattachAll(pendingWork: PendingWork | undefined, boxFor: (agentId: string) => AcpBox | undefined, nameOf: (agentId: string) => string | undefined): Promise<void> {
    const open = pendingWork?.open().filter(item => item.kind === "delegate" && item.data?.mode === "session") ?? [];
    const byAgent = new Map<string, typeof open>();
    for (const item of open) byAgent.set(item.agentId, [...(byAgent.get(item.agentId) ?? []), item]);
    for (const [agentId, items] of byAgent) {
      const box = boxFor(agentId);
      const agentName = nameOf(agentId);
      if (box === undefined || agentName === undefined) continue;
      await this.reattach(
        box,
        items.map(item => ({ recordId: item.id, agentId, agentName, conversation: item.parent, jobId: item.child,
          brief: item.brief, workId: item.workId, data: item.data as unknown as SessionData & { engine: string } }))
      );
    }
  }

  private async answerTo(watch: Watch, rpcId: number, timeoutMs: number): Promise<Record<string, unknown> | undefined> {
    // A cursor of its own: the loop's cursor is the loop's. Events are kept, so both see all.
    const deadline = (this.deps.now ?? Date.now)() + timeoutMs;
    let since = 0;
    while ((this.deps.now ?? Date.now)() < deadline) {
      const page = await cleanupBox(watch.box).acpEvents({ session_id: watch.jobId, since, timeout_ms: 1_000 });
      for (const event of page.events) {
        since = event.seq;
        if (event.kind === "response" && event.message?.id === rpcId) return event.message;
      }
      if (!page.running) return undefined;
    }
    return undefined;
  }

  private async loop(watch: Watch): Promise<void> {
    while (!watch.stopped) {
      let page: Awaited<ReturnType<AcpBox["acpEvents"]>>;
      try {
        page = await cleanupBox(watch.box).acpEvents({ session_id: watch.jobId, since: watch.since, timeout_ms: this.deps.eventsTimeoutMs ?? 25_000 });
      } catch (error) {
        this.deps.log?.(`acp ${watch.jobId}: events unreachable (${error instanceof Error ? error.message : String(error)}); retrying`);
        await new Promise(resolve => setTimeout(resolve, 2_000));
        continue;
      }
      // acpClose can publish the exit before its response reaches this host. Wait for
      // that operation so its own shutdown is not mistaken for an unsolicited crash.
      if (watch.admitting) await watch.admitting.catch(() => undefined);
      if (watch.closing) await watch.closing.catch(() => undefined);
      for (const event of page.events) {
        if (watch.closing) await watch.closing.catch(() => undefined);
        // A keeper told to stop while a poll was out hands nothing on: the next keeper will.
        if (watch.stopped) return;
        watch.since = event.seq;
        await this.handle(watch, event);
      }
      if (watch.stopped) return;
      if (!page.running) {
        // The engine is gone. A brief in flight is failed; the watch ends either way.
        watch.stopped = true;
        this.watches.delete(watch.jobId); this.deps.onClose?.(watch.jobId);
        if (watch.inFlight !== undefined) this.settle(watch, "failed", `the engine exited (${page.exit_code ?? "unknown"}) before answering`);
        return;
      }
    }
  }

  private async handle(watch: Watch, event: AcpEvent): Promise<void> {
    if (event.kind === "update") {
      const update = (event.message?.params as { update?: { sessionUpdate?: string; content?: { text?: string } } } | undefined)?.update;
      if (update?.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string" && watch.inFlight !== undefined) {
        watch.inFlight.text += update.content.text;
      }
      return;
    }
    if (event.kind === "request") {
      await this.engineAsks(watch, event.message!);
      return;
    }
    if (event.kind === "response") {
      if (watch.inFlight === undefined || event.message?.id !== watch.inFlight.promptRpcId) return;
      const message = event.message;
      if (message.error !== undefined) {
        const text = String((message.error as { message?: unknown }).message ?? "the engine refused the prompt");
        this.settle(watch, "failed", `the engine reported a failure: ${text}`);
        return;
      }
      const stop = String((message.result as { stopReason?: unknown })?.stopReason ?? "");
      if (stop === "end_turn") this.settle(watch, "done", "the engine reported it completed the brief");
      else if (stop === "cancelled") this.settle(watch, "aborted", "the engine confirmed the cancel");
      else if (stop === "max_turn_requests") this.settle(watch, "aborted", "the engine reached its turn budget");
      else this.settle(watch, "failed", `the engine stopped with ${stop || "no reason"}`);
      return;
    }
    if (event.kind === "exit") {
      watch.stopped = true;
      this.watches.delete(watch.jobId); this.deps.onClose?.(watch.jobId);
      if (watch.inFlight !== undefined) this.settle(watch, "failed", `the engine exited (${event.exit_code ?? "unknown"}) before answering`);
    }
  }

  /** The engine asked something. Only a permission question is answered; anything else is refused by name. */
  private async engineAsks(watch: Watch, message: Record<string, unknown>): Promise<void> {
    const rpcId = message.id as number | string;
    if (watch.inFlight && this.stale(watch.agentId, watch.inFlight)) { await cleanupBox(watch.box).acpReply({session_id:watch.jobId,rpc_id:rpcId,error:{code:-32000,message:"Work cancelled"}}); return; }
    if (message.method !== "session/request_permission") {
      await watch.box.acpReply({ session_id: watch.jobId, rpc_id: rpcId, error: { code: -32601, message: `${String(message.method)} is not something this host answers` } }).catch(() => undefined);
      return;
    }
    const params = (message.params ?? {}) as { sessionId?: string; toolCall?: { name?: string; title?: string; rawInput?: unknown }; options?: { optionId: string; kind: string }[] };
    const options = Array.isArray(params.options) ? params.options : [];
    const choice = (kind: string) => {
      const id = options.find(o => o?.kind === kind)?.optionId;
      return typeof id === "string" && id && options.filter(o => o?.optionId === id).length === 1 ? id : undefined;
    };
    const allowOnce = choice("allow_once"), deny = choice("reject_once");
    const reply = (optionId?: string) => (optionId && optionId === allowOnce ? watch.box : cleanupBox(watch.box)).acpReply({ session_id: watch.jobId, rpc_id: rpcId,
      result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } }).catch(() => undefined);
    const flight = watch.inFlight;
    const cancelled = () => !!watch.closing || watch.stopped || watch.inFlight !== flight || (!!flight && this.stale(watch.agentId, flight));
    if (!flight || cancelled() || params.sessionId !== watch.engineSessionId || !params.toolCall || !allowOnce) {
      await reply(deny);
      return;
    }
    const name = params.toolCall.name;
    const engineTool = typeof name === "string" ? name.trim() : "";
    const raw = params.toolCall.rawInput;
    const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const consent = await awaitDelegatedConsent(
      this.deps.policy,
      { agentId: watch.agentId, agentName: watch.agentName, jobId: watch.jobId, engineTool, input,
        ...askedInRoutine(watch.conversation), ...(flight.workId ? {returnTo:this.deps.returnFor?.(watch.agentId,watch.conversation,flight.workId,delegationIn(flight.scope?.lineage?.work,flight.workId))} : {}) },
      { cancelled, now: this.deps.now, pollMs: this.deps.consentPollMs, waitMs: this.deps.consentWaitMs, log: this.deps.log, by: "acp-delegate" }
    );
    if (watch.stopped) return;
    await reply(consent.allow && !cancelled() ? allowOnce : deny);
    if (cancelled()) return;
    if (!consent.allow && consent.timedOut === true) {
      // The engine would hold the turn open for ever on a question nobody answered (measured);
      // the host ends it instead, and the brief settles as aborted when the engine confirms.
      this.deps.log?.(`acp ${watch.jobId}: consent timed out; cancelling the turn`);
      await watch.box.acpSend({ session_id: watch.jobId, method: "session/cancel", params: { sessionId: watch.engineSessionId }, notify: true }).catch(() => undefined);
      void this.awaitCancel(watch, "nobody answered the engine's permission question within the consent wait");
    }
  }

  private settle(watch: Watch, outcome: "done" | "failed" | "aborted" | "unknown", why: string): void {
    const { inFlight, box } = watch;
    watch.inFlight = undefined;
    if (inFlight === undefined) return;
    // Asked after the engine's word, never instead of it (INV-1258); the commit waits for git.
    void (async () => {
      const worktree = !this.stale(watch.agentId, inFlight) && box.exec !== undefined ? await worktreeState(box as Pick<BoxClient, "exec">, watch.cwd) : undefined;
      // The report comes back as a file in the session form (INV-1261); read before the event decides.
      const delivery = !this.stale(watch.agentId, inFlight) && box.readFile !== undefined ? await readReportFile(box as Pick<BoxClient, "readFile">, watch.report) : undefined;
      const judged = judgeWithReport({ outcome, why }, delivery);
      const committed = this.deps.pendingWork?.commitDelegate(watch.jobId, judged.outcome, { why: judged.why, ...(worktree !== undefined ? { worktree: describeWorktree(worktree) } : {}) }) ?? true;
      if (!committed || this.stale(watch.agentId, inFlight)) return;
      const answer = judged.outcome === "done" && inFlight.text.trim() !== "" ? ` Its answer: ${inFlight.text.trim().slice(0, 1_500)}` : "";
      this.deps.deliver(
        watch.agentId,
        `${delegateEndedNote(watch.jobId, inFlight.brief, { ...judged, ...(worktree !== undefined ? { worktree } : {}), ...(delivery !== undefined ? { delivery } : {}) })}${answer}${watch.stopped ? "" : ` [The session stays open: continue it with Delegate session_id=${watch.jobId}, or close it.]`}`,
        watch.conversation, inFlight.workId, inFlight.scope
      );
    })();
  }
}
