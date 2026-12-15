/** Recovery of a reply is a transport decision, never acceptance of the underlying work. */
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { Delivery, Deliveries } from "./deliveries.ts";
import type { Task } from "./tasks.ts";
import { outboundId, type Outbox, type Receipt } from "./outbox.ts";
import { answerDeliveryId, describePurpose } from "./outbound.ts";
import { appendLineDurably, readRecords, type LedgerKind } from "./jsonl.ts";
import { redactText } from "./secret-redaction.ts";
export const LEDGER_KIND: LedgerKind = "record";
const STALE_MS = 7 * 24 * 3_600_000;
type Phase = "sending" | "sent" | "unknown" | "discarded";
interface SendingProof {
  contentHash: string;
  receiptId: string;
  authorityHash: string;
  deliveryHash: string;
}
interface Decision {
  proof?: SendingProof;
  schema: "delivery-disposition/v1";
  id: string;
  phase: Phase;
  by: string;
  at: string;
  delivery: Delivery;
  title: string;
  reason?: string;
  externalEffectUnconfirmed?: boolean;
  /** On `sent` and `discarded`: the reply had been written down as not confirmed before. What a thread's mark reads to say "sent again". */
  afterUnconfirmed?: true;
}
export interface RecoveryView {
  id: string;
  title: string;
  agentId: string;
  taskId?: string;
  conversation: string;
  destination: string;
  at: string;
  phase: "ready" | "waiting" | "needs_review" | "cancelled" | Phase;
  source: "verified" | "legacy" | "missing" | "conflict";
  reason: string;
  content: string;
  contentIncluded: boolean;
  canSend: boolean;
  canDiscard: boolean;
  token: string;
  externalEffectUnconfirmed?: boolean;
}
/**
 * A reply whose send was not confirmed and that is still owed: what "Needs you" lists and a person is told of.
 * `fateKnown`: it is known not to have gone; otherwise it may or may not have arrived.
 */
export interface UnsentReply {
  id: string;
  agentId: string;
  conversation: string;
  chatKey: string;
  taskId?: string;
  /** Who asked, as the door named them. */
  identity?: string;
  /** The message it answers: what its bubble in the thread is found by. */
  messageId?: string;
  /** When the send was found not confirmed. */
  at: string;
  /** The host's sentence about it, with the channel's own error words when there were any. */
  reason: string;
  fateKnown: boolean;
}

/** What a reply's bubble now says, by the reply's id and the conversation it is in: what a page showing that conversation re-reads on. */
export interface ReplyMarkEvent { type: "reply_mark"; id: string; agentId: string; conversation: string; state: ReplyMark["state"] }

/** A reply's state for its bubble: not confirmed sent (`unknown`, `not-sent`), or settled since (`sent` again, `discarded`) at `at` by `settledBy`. */
export interface ReplyMark extends UnsentReply {
  state: "unknown" | "not-sent" | "sent" | "discarded";
  settledBy?: string;
}

interface Dependencies {
  deliveries: Deliveries;
  outbox: Outbox;
  decisionsPath: string;
  task: (id: string) => Task | undefined;
  reply: (delivery: Delivery) => string;
  isWorking: (delivery: Delivery) => boolean;
  send: (delivery: Delivery, reply: string) => Promise<void>;
  revoked?: (id: string) => boolean;
  /** Told once, when a reply is first written down as not confirmed sent: the moment a person is told (INV-2849). */
  onUnsent?: (reply: UnsentReply) => void;
  /** Told each time what a reply's bubble says changes: not confirmed, then sent again or given up. The page reads its thread again on it. */
  onMark?: (event: ReplyMarkEvent) => void;
  now?: () => Date;
  workingSnapshot?: () => ReadonlySet<string>;
}

export const replyExecutionKey = (agentId: string, conversation = "main"): string => JSON.stringify([agentId, conversation]);

export class DeliveryRecovery {
  private readonly signingKey = randomBytes(32);
  private readonly busy = new Set<string>();
  private readonly unreadable = new Set<number>(); // lines of the decisions ledger already reported as skipped
  private readonly original = new Set<string>();
  private readonly now: () => Date;
  constructor(private readonly deps: Dependencies) {
    this.now = deps.now ?? (() => new Date());
  }

  async trackOriginal<T>(id: string, run: () => Promise<T>): Promise<T> {
    this.original.add(id);
    try {
      return await run();
    } finally {
      this.original.delete(id);
    }
  }
  private isWorking(delivery: Delivery, observed?: boolean): boolean {
    return this.original.has(delivery.id) || (observed ?? this.deps.isWorking(delivery));
  }
  private hash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }
  private deliveryHash(row: Delivery): string {
    return this.hash(
      JSON.stringify([
        row.id,
        row.messageId,
        row.agentId,
        row.chatKey,
        row.incarnation ?? 1,
        row.conversation,
        row.taskId,
        row.identity,
        row.kind,
        row.recoveryVersion,
        row.at,
        row.before,
      ]),
    );
  }
  private authorityHash(delivery: Delivery): string {
    const task = delivery.taskId ? this.deps.task(delivery.taskId) : undefined,
      root = task?.workRoot?.state;
    return this.hash(
      JSON.stringify([
        task?.id,
        task?.requester,
        task?.assigneeId,
        task?.sourceMessageId,
        task?.conversation,
        root?.id,
        root?.owner,
        root?.conversation,
        root?.generation,
        root?.epoch,
        root?.unresolved,
        root?.status === "cancelled",
        root?.messages,
        task?.mandate,
        task?.workRoot?.cancellation,
      ]),
    );
  }
  private content(delivery: Delivery): string {
    try {
      return this.deps.reply(delivery).trim();
    } catch {
      return "";
    }
  }

  private decisions(): Map<string, Decision> {
    const rows = new Map<string, Decision>();
    // A line that does not parse is skipped and said once; a line that parses and is not a valid decision still holds recovery (INV-2848).
    const skipped = (line: number, detail: string): void => {
      if (this.unreadable.has(line)) return;
      this.unreadable.add(line);
      console.error(`[delivery] line ${line} of ${this.deps.decisionsPath} is unreadable and was skipped (${detail})`);
    };
    for (const row of readRecords<Decision>(this.deps.decisionsPath, skipped)) {
      if (
        row.schema !== "delivery-disposition/v1" ||
        !row.id ||
        !["sending", "sent", "unknown", "discarded"].includes(row.phase) ||
        row.delivery?.id !== row.id ||
        !row.by ||
        !row.at
      )
        throw new Error("Invalid delivery disposition; recovery is held until its durable record is restored.");
      rows.set(row.id, row);
    }
    return rows;
  }
  private record(
    delivery: Delivery,
    title: string,
    phase: Phase,
    by: string,
    extras: Partial<Pick<Decision, "reason" | "externalEffectUnconfirmed" | "proof" | "afterUnconfirmed">> = {},
  ): void {
    appendLineDurably(
      this.deps.decisionsPath,
      JSON.stringify({
        schema: "delivery-disposition/v1",
        id: delivery.id,
        phase,
        by,
        at: this.now().toISOString(),
        delivery: { ...delivery, ...(delivery.requestTitle ? { requestTitle: redactText(delivery.requestTitle) } : {}) },
        title,
        ...extras,
        ...(extras.reason ? { reason: redactText(extras.reason) } : {}),
      } satisfies Decision),
    );
    // After the line is on disk: a page that reads its thread on this finds the mark already there.
    const state = phase === "unknown" ? (extras.externalEffectUnconfirmed === true ? "unknown" : "not-sent") : extras.afterUnconfirmed === true && (phase === "sent" || phase === "discarded") ? phase : undefined;
    if (state === undefined) return;
    try {
      this.deps.onMark?.({ type: "reply_mark", id: delivery.id, agentId: delivery.agentId, conversation: delivery.conversation, state });
    } catch (error) {
      console.error(`[delivery] the mark of ${delivery.id} was not announced: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  /** Writes a reply down as not confirmed sent, and says so once: the one place a reply becomes a person's to look at. */
  private unconfirmed(delivery: Delivery, title: string, by: string, reason: string): void {
    this.record(delivery, title, "unknown", by, { reason, externalEffectUnconfirmed: true });
    const told = this.unsentOf(this.decisions().get(delivery.id));
    if (told === undefined) return;
    try {
      this.deps.onUnsent?.(told);
    } catch (error) {
      console.error(`[delivery] the notice about ${delivery.id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  private unsentOf(decision: Decision | undefined): UnsentReply | undefined {
    if (decision === undefined || (decision.phase !== "unknown" && !(decision.phase === "sending" && decision.afterUnconfirmed))) return undefined;
    const { delivery } = decision;
    return {
      id: decision.id, agentId: delivery.agentId, conversation: delivery.conversation, chatKey: delivery.chatKey,
      ...(delivery.taskId !== undefined ? { taskId: delivery.taskId } : {}), ...(delivery.identity !== undefined ? { identity: delivery.identity } : {}),
      ...(delivery.messageId !== undefined ? { messageId: delivery.messageId } : {}),
      at: decision.at, reason: decision.reason ?? "The send was not confirmed.", fateKnown: decision.externalEffectUnconfirmed !== true,
    };
  }
  /** The replies still owed whose send was not confirmed, oldest first: read from the ledger, so a restart lists the same ones. */
  unsent(): UnsentReply[] {
    const owed = new Set(this.deps.deliveries.entries().map(row => row.id));
    return [...this.decisions().values()].flatMap(decision => (owed.has(decision.id) ? [this.unsentOf(decision)] : [])).filter(reply => reply !== undefined);
  }
  /** Whom an owed reply answers: what whose-it-is is read from (web/reply-owner.ts). Undefined when there is no such reply. */
  asked(id: string): Pick<Delivery, "taskId" | "identity" | "agentId" | "conversation"> | undefined {
    return this.pending(id) ?? this.decisions().get(id)?.delivery;
  }
  /**
   * What a conversation's thread marks on a reply's own bubble (INV-2849): the replies of this agent there whose send was not
   * confirmed — still owed, or since sent again or discarded, with when and by whom.
   */
  marks(agentId: string, conversation: string): ReplyMark[] {
    const owed = new Set(this.deps.deliveries.entries().map(row => row.id));
    const out: ReplyMark[] = [];
    for (const decision of this.decisions().values()) {
      const { delivery } = decision;
      if (delivery.agentId !== agentId || delivery.conversation !== conversation) continue;
      const unsent = owed.has(decision.id) ? this.unsentOf(decision) : undefined;
      if (unsent !== undefined) out.push({ ...unsent, state: unsent.fateKnown ? "not-sent" : "unknown" });
      else if (decision.afterUnconfirmed === true && (decision.phase === "sent" || decision.phase === "discarded")) {
        const was = this.unsentOf({ ...decision, phase: "unknown" })!;
        out.push({ ...was, state: decision.phase, settledBy: decision.by });
      }
    }
    return out;
  }
  private transport(): Map<string, Receipt[]> {
    const rows = new Map<string, Receipt[]>();
    for (const receipt of this.deps.outbox.entries()) {
      const id = answerDeliveryId(receipt.purpose);
      if (id) {
        const group = rows.get(id) ?? [];
        group.push(receipt);
        rows.set(id, group);
      }
    }
    return rows;
  }
  private pending(id: string): Delivery | undefined {
    return this.deps.deliveries.entries().find(row => row.id === id);
  }

  private view(
    delivery: Delivery,
    decision?: Decision,
    includeContent = true,
    capturedContent?: string,
    observedWorking?: boolean,
    transport = this.transport(),
  ): RecoveryView {
    const id = delivery.id,
      working = this.isWorking(delivery, observedWorking);
    const task = delivery.taskId ? this.deps.task(delivery.taskId) : undefined;
    const title = redactText(
      task?.title || delivery.requestTitle || decision?.title || `Old reply from ${delivery.at.slice(0, 10)}; original request unavailable`,
    ).slice(0, 200);
    const raw = includeContent ? (capturedContent ?? this.content(delivery)) : "";
    const root = task?.workRoot;
    const causal =
      !!delivery.messageId && (task?.sourceMessageId === delivery.messageId || root?.requests?.some(row => row.id === delivery.messageId));
    const conflict =
      task &&
      (task.assigneeId !== delivery.agentId ||
        (task.conversation ?? "main") !== delivery.conversation ||
        (root &&
          (root.state.owner !== delivery.agentId ||
            root.state.conversation !== delivery.conversation ||
            (root.state.taskId !== undefined && root.state.taskId !== task.id))));
    const source: RecoveryView["source"] = !task
      ? "missing"
      : conflict
        ? "conflict"
        : causal && root && !root.state.unresolved
          ? "verified"
          : "legacy";
    let phase: RecoveryView["phase"] = "ready",
      reason = "The original request and reply are linked.";
    if (working) {
      phase = "waiting";
      reason = "The original execution has not finished.";
    } else if (!this.deps.deliveries.isCurrent(delivery) || root?.cancellation || root?.state.status === "cancelled") {
      phase = "cancelled";
      reason = "This work was cancelled; its old reply will not be sent.";
    } else if ((includeContent && !raw) || !task) {
      phase = "needs_review";
      reason = "The original request or reply is unavailable; do not reconstruct or resend it.";
    } else if (delivery.kind === "interaction" && (task.status === "done" || task.status === "dropped")) {
      phase = "needs_review";
      reason = "The interaction has ended but an old reply remains pending.";
    } else if (
      delivery.recoveryVersion !== 1 ||
      source !== "verified" ||
      !Number.isFinite(Date.parse(delivery.at)) ||
      this.now().getTime() - Date.parse(delivery.at) > STALE_MS
    ) {
      phase = "needs_review";
      reason =
        source === "conflict"
          ? "The sending agent differs from the task's current assignee; inspect the reply and destination."
          : "This historical reply requires inspection before sending.";
    }
    if (!includeContent && phase === "ready") reason = "Open this reply to inspect its content and current authorization.";
    const receipts = transport.get(id) ?? [];
    if (!decision && receipts.length && !working && phase !== "cancelled") {
      phase = "unknown";
      reason = "An earlier transport receipt exists without a confirmed reply disposition; inspect it before sending again.";
    }
    if (decision) {
      phase = decision.phase === "sending" && !this.busy.has(id) ? "unknown" : decision.phase;
      reason =
        decision.reason ??
        (phase === "unknown" ? "A prior send may have reached the recipient; its outcome is unknown." : `Reply disposition: ${phase}.`);
    }
    const canSend =
      includeContent &&
      this.deps.deliveries.isCurrent(delivery) &&
      !!raw &&
      !!task &&
      !working &&
      !root?.cancellation &&
      root?.state.status !== "cancelled" &&
      !["sending", "sent", "discarded"].includes(phase);
    const row = {
      id,
      title,
      agentId: delivery.agentId,
      ...(delivery.taskId ? { taskId: delivery.taskId } : {}),
      conversation: delivery.conversation,
      destination: delivery.chatKey,
      at: delivery.at,
      phase,
      source,
      reason,
      content: redactText(raw).slice(0, 8000),
      contentIncluded: includeContent,
      canSend,
      canDiscard: !working && phase !== "sent" && phase !== "discarded",
      ...(decision?.externalEffectUnconfirmed || phase === "unknown" ? { externalEffectUnconfirmed: true } : {}),
    };
    const signature = JSON.stringify([
      row,
      createHash("sha256").update(raw).digest("hex"),
      task?.updatedAt,
      task?.workRoot,
      decision,
      receipts,
    ]);
    return { ...row, token: createHmac("sha256", this.signingKey).update(signature).digest("hex") };
  }
  preview(id: string): RecoveryView | undefined {
    const decision = this.decisions().get(id),
      delivery = this.pending(id) ?? decision?.delivery;
    return delivery ? this.view(delivery, decision) : undefined;
  }
  list(limit = 50, offset = 0, allowed: (row: Delivery) => boolean = () => true, all = false): RecoveryView[] {
    const decisions = this.decisions(),
      deliveries = new Map(this.deps.deliveries.entries().map(row => [row.id, row])),
      working = this.deps.workingSnapshot?.(),
      transport = this.transport();
    for (const row of decisions.values()) if (!deliveries.has(row.id)) deliveries.set(row.id, row.delivery);
    const start = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;
    const count = all ? Number.MAX_SAFE_INTEGER : Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.trunc(limit))) : 50;
    return [...deliveries.values()]
      .filter(allowed)
      .slice(start, start + count)
      .map(row =>
        this.view(row, decisions.get(row.id), false, undefined, working?.has(replyExecutionKey(row.agentId, row.conversation)), transport),
      );
  }
  private pinned(id: string, token: string): { delivery: Delivery; view: RecoveryView; content: string } {
    const decision = this.decisions().get(id),
      delivery = this.pending(id) ?? decision?.delivery;
    if (!delivery) throw new Error("The original reply is unavailable.");
    const content = this.content(delivery),
      view = this.view(delivery, decision, true, content);
    if (view.token !== token) throw new Error("The reply or its state changed; preview it again before acting.");
    return { delivery, view, content };
  }
  private cleanDiscarded(delivery: Delivery): void {
    for (const receipt of this.deps.outbox.pending())
      if (answerDeliveryId(receipt.purpose) === delivery.id) this.deps.outbox.dropped(receipt.id, "Reply discarded by the operator");
    this.deps.deliveries.close(delivery.id);
  }
  discard(id: string, token: string, by: string): RecoveryView {
    const existing = this.preview(id);
    if (existing?.phase === "discarded") {
      this.cleanDiscarded(this.decisions().get(id)!.delivery);
      return this.preview(id)!;
    }
    const { delivery, view } = this.pinned(id, token);
    if (!view.canDiscard)
      throw new Error(
        view.phase === "sent"
          ? "The reply has already been sent; discarding cannot undo it."
          : "The original reply is still active; stop its work or wait before managing recovery.",
      );
    if (view.phase !== "discarded")
      this.record(delivery, view.title, "discarded", by, {
        reason: "The operator chose not to send this old reply.",
        ...(this.busy.has(id) || view.phase === "unknown" ? { externalEffectUnconfirmed: true } : {}),
        ...(this.decisions().get(id)?.phase === "unknown" ? { afterUnconfirmed: true as const } : {}),
      });
    // The durable decision comes first; old queue callbacks cannot undo it, even after compaction.
    this.cleanDiscarded(delivery);
    return this.preview(id)!;
  }
  async send(id: string, token: string, by: string): Promise<RecoveryView> {
    if (this.deps.revoked?.(id)) throw Error("This reply was revoked by the operator.");
    const existing = this.preview(id);
    if (existing?.phase === "sent") return existing;
    const { delivery, view, content } = this.pinned(id, token);
    if (!view.canSend || this.busy.has(id)) throw new Error("This reply cannot be sent in its current state.");
    const again = this.decisions().get(id)?.phase === "unknown" ? { afterUnconfirmed: true as const } : {};
    const proof: SendingProof = {
      contentHash: this.hash(content),
      receiptId: outboundId(delivery.chatKey, describePurpose({ kind: "answer", deliveryId: id }), content),
      authorityHash: this.authorityHash(delivery),
      deliveryHash: this.deliveryHash(delivery),
    };
    this.record(delivery, view.title, "sending", by, { proof, ...again, ...(again.afterUnconfirmed ? { reason: view.reason, externalEffectUnconfirmed: view.externalEffectUnconfirmed === true } : {}) });
    this.busy.add(id);
    try {
      if (again.afterUnconfirmed) this.deps.outbox.release(proof.receiptId);
      await this.deps.send(delivery, content);
      if (this.decisions().get(id)?.phase === "discarded") {
        this.record(delivery, view.title, "discarded", by, {
          reason: "The old send had already started when it was discarded; it may have reached the recipient.",
          externalEffectUnconfirmed: true,
        });
      } else {
        this.record(delivery, view.title, "sent", by, again);
        this.deps.deliveries.close(id);
      }
    } catch (error) {
      if (this.decisions().get(id)?.phase !== "discarded")
        this.unconfirmed(delivery, view.title, by, `The send was not confirmed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`);
    } finally {
      this.busy.delete(id);
    }
    return this.preview(id)!;
  }
  /**
   * The door that asked is about to send the reply itself (INV-2849). The send is claimed first, durably, exactly as a
   * recovery send is: the debt stays open, the sweep leaves it alone while the claim is held, and a stop before
   * `settleOriginal` reads as "unknown" after the restart — a person decides, and nothing sends it a second time on a
   * guess. The debt used to be closed before this send: a vendor failure or a stop in between lost the answer, with
   * nothing left that owed it. False when there is no such debt to claim.
   */
  claimOriginal(id: string, by = "channel"): boolean {
    const delivery = this.pending(id);
    if (delivery === undefined || this.busy.has(id)) return false;
    const content = this.content(delivery);
    const proof: SendingProof = {
      contentHash: this.hash(content),
      receiptId: outboundId(delivery.chatKey, describePurpose({ kind: "answer", deliveryId: id }), content),
      authorityHash: this.authorityHash(delivery),
      deliveryHash: this.deliveryHash(delivery),
    };
    this.record(delivery, this.view(delivery, undefined, false).title, "sending", by, { proof });
    this.busy.add(id);
    return true;
  }

  /** The door's send came back: sent, and the debt is closed; or not confirmed, and it stays owed as "unknown" for a person. */
  settleOriginal(id: string, outcome: { sent: true } | { sent: false; reason: string }, by = "channel"): void {
    if (!this.busy.delete(id)) return;
    const decision = this.decisions().get(id);
    if (decision === undefined) return;
    const { delivery, title } = decision;
    if (decision.phase === "discarded") {
      if (outcome.sent) this.record(delivery, title, "discarded", by, { reason: "The send had already started when it was discarded; it reached the recipient.", externalEffectUnconfirmed: true });
      return;
    }
    if (outcome.sent) {
      this.record(delivery, title, "sent", by);
      this.deps.deliveries.close(id);
      return;
    }
    this.unconfirmed(delivery, title, by, `The send was not confirmed: ${outcome.reason.slice(0, 200)}`);
  }

  async sweep(): Promise<void> {
    const decisions = this.decisions(),
      entries = this.deps.deliveries.entries(),
      working = this.deps.workingSnapshot?.(),
      transport = this.transport();
    for (const delivery of entries) {
      if (this.deps.revoked?.(delivery.id)) continue;
      const observed = working?.has(replyExecutionKey(delivery.agentId, delivery.conversation));
      const meta = this.view(delivery, decisions.get(delivery.id), false, undefined, observed, transport);
      // A send that was under way when the process stopped (claimed, never settled) is written down as unknown here, once,
      // so it is listed and its person told; the next sweep finds it already written.
      const cutOff = decisions.get(delivery.id)?.phase === "sending" && !this.busy.has(delivery.id);
      if (meta.phase === "unknown" && (!decisions.has(delivery.id) || cutOff))
        this.unconfirmed(delivery, meta.title, "host", cutOff ? "The host stopped while this reply was being sent; it may or may not have arrived." : meta.reason);
      else if (meta.phase === "discarded") this.cleanDiscarded(delivery);
      else if (meta.phase === "ready") {
        const candidate = this.view(delivery, decisions.get(delivery.id), true, undefined, observed, transport);
        if (candidate.phase === "ready") await this.send(delivery.id, candidate.token, "host");
      }
    }
  }
  /** Rechecked before every outbox retry, including jobs already queued in a chat's chain. */
  authorizeReceipt(receipt: Pick<Receipt, "purpose"> & Partial<Pick<Receipt, "id" | "text" | "chatKey">>): {
    allow: boolean;
    terminal?: boolean;
    reason?: string;
  } {
    const id = answerDeliveryId(receipt.purpose);
    if (id === null) return { allow: false, reason: "The answer receipt has no delivery identity" };
    if (!id) return { allow: true };
    if (this.deps.revoked?.(id)) return { allow: false, terminal: true, reason: "The reply was revoked by the operator" };
    const decision = this.decisions().get(id);
    const delivery = this.pending(id) ?? decision?.delivery;
    const root = delivery?.taskId ? this.deps.task(delivery.taskId)?.workRoot : undefined;
    if (root?.cancellation || root?.state.status === "cancelled") return { allow: false, terminal: true, reason: "The work was cancelled" };
    if (decision?.phase === "sent" || decision?.phase === "discarded")
      return { allow: false, terminal: true, reason: "The reply has ended or was discarded" };
    if (decision?.phase !== "sending" || !this.busy.has(id) || !decision.proof)
      return { allow: false, reason: "A reply recovery must claim and pin the send before any retry" };
    const proof = decision.proof;
    if (
      !delivery ||
      !this.deps.deliveries.isCurrent(delivery) ||
      !this.deps.deliveries.isCurrent(decision.delivery) ||
      this.isWorking(delivery)
    )
      return { allow: false, reason: "The channel or original execution changed" };
    if (this.deliveryHash(delivery) !== proof.deliveryHash || this.authorityHash(delivery) !== proof.authorityHash)
      return { allow: false, reason: "The reply's source or work authority changed" };
    if (
      this.hash(this.content(delivery)) !== proof.contentHash ||
      receipt.text === undefined ||
      receipt.chatKey !== decision.delivery.chatKey ||
      receipt.id !== proof.receiptId ||
      this.hash(receipt.text) !== proof.contentHash
    )
      return { allow: false, reason: "This receipt is not the pinned reply and destination" };
    return { allow: true };
  }
  allowReceipt(receipt: Pick<Receipt, "purpose"> & Partial<Pick<Receipt, "id" | "text" | "chatKey">>): boolean {
    return this.authorizeReceipt(receipt).allow;
  }
}
