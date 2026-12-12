/**
 * What was put into a chat for an approval or a question, by the wait's id, and what becomes of it when the wait ends (INV-2931).
 *
 * A wait ends in one place at the host (host/approval-ending.ts, host/question-expiry.ts), and the page is told. The
 * card already sent into a chat was not: answered in the app, expired, or withdrawn with its work, it kept its buttons,
 * and a press was told "no longer waiting". The settlement was right and the card was behind it.
 *
 * Here every approval or question pushed to a chat is written down under its wait's id: which door, the handle that
 * rewrites the card where the door gave one, where it went, and the card as it was drawn. The ledger is on disk and
 * replayed at start, so a wait that ends after a restart still finds its card. When the wait ends, `ended` is called
 * once with how:
 *
 *   - a door that can rewrite what it sent (`endWaitCard`) redraws the card as ended, with how it ended on the card
 *     itself and no buttons;
 *   - a door that cannot, or a wait that went out as words, gets one short line in the same chat saying how it ended,
 *     unless it was answered in that chat, where the reply has already said so;
 *   - a redraw the vendor refuses is logged and the card stays as it was: a press on it is still answered plainly.
 *
 * Nothing here decides an ending or delays one. The host has settled before this is told.
 */

import type { ApprovalEnding } from "../host/approval-ending.ts";
import type { PersonWait, PersonWaits, WaitEnding } from "../host/person-waits.ts";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import { type ApprovalReply, chatCommand, parseApprovalReply, parseTargetedConsent } from "./commands.ts";
import type { ApprovalCardState, ChannelAdapter, QuestionCardState } from "./manager.ts";
import type { PushedApprovals, WrittenAt } from "./pushed-approvals.ts";
import { CONSENT_GONE, consentFallbackText, consentTitle, questionText, questionTitle } from "./strings.ts";

/** How a wait shown in a chat ended. `gone`: it no longer waits and this process did not see how (it ended while the host was down). */
export type CardEnding = ApprovalEnding | WaitEnding | { how: "gone" };

type Drawn = { kind: "approval"; card: ApprovalCardState } | { kind: "question"; card: QuestionCardState };

/** A card to redraw as ended: what it showed, and the one line that says how it ended, by whom and where. */
export type EndedWaitCard = Drawn & { how: CardEnding["how"]; mark: string };

/** One approval or question as it went into a chat. */
export type SentWaitCard = PersonWait & Drawn & {
  /** The door that sent it: the only one whose handle this is. */
  adapter: string;
  /** What `endWaitCard` takes. Absent when it went out as words, or the door returned none. */
  handle?: string;
  identity: string;
  chatKey?: string;
};

/** Where a wait goes: the door, the person, and the chat or thread that asked when there is one. */
export interface Addressed { adapter: ChannelAdapter; identity: string; chatKey?: string | undefined }

export interface WaitCardsDeps {
  /** Opened on first use; null path keeps it in memory, which is what a test wants and a host must not. */
  ledger: () => PersonWaits<SentWaitCard>;
  adapter: (name: string) => ChannelAdapter | undefined;
  /** Whether the host still has this wait open. */
  waits: (kind: Drawn["kind"], waitId: string) => boolean;
  /** The name a person reads for a roster id. */
  personName?: ((personId: string) => string | undefined) | undefined;
  log: (line: string) => void;
}

const detailOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The line an ended card carries: how it ended, and for an answer who gave it and where. An expiry and a withdrawal
 * name nobody, because nobody refused.
 */
export function endingMark(ending: CardEnding, said: { here?: boolean; personName?: WaitCardsDeps["personName"] } = {}, locale: Locale = DEFAULT_LOCALE): string {
  if (ending.how === "withdrawn") return tr(`wait.ended.withdrawn.${ending.why}`, locale);
  const word = tr(`wait.ended.${ending.how}`, locale);
  if (ending.how === "expired" || ending.how === "gone") return word;
  const person = /(?:^|\s)user:(\S+)/.exec(ending.by)?.[1];
  const who = said.personName?.(person ?? ending.by);
  const inChat = /(?:^|\s)channel:/.test(ending.by);
  const where = said.here === true ? "here" : inChat ? "chat" : person !== undefined || ending.by === "user" ? "app" : undefined;
  return [word, who, where === undefined ? undefined : tr(`wait.ended.where.${where}`, locale)].filter(part => part !== undefined && part !== "").join(" · ");
}

/** The one line a chat gets where the card cannot be redrawn: which request, and its mark. */
export function endedLine(ended: EndedWaitCard, locale: Locale = DEFAULT_LOCALE): string {
  const title = ended.kind === "approval" ? consentTitle(ended.card.agentName, locale) : questionTitle(ended.card.agentName, locale);
  const first = (ended.kind === "approval" ? ended.card.description : ended.card.question).split("\n")[0] ?? "";
  return tr("wait.ended.line", locale, { title, what: first.length > 60 ? `${first.slice(0, 60)}…` : first, mark: ended.mark });
}

/**
 * Who may answer a wait's card in a chat, by its buttons or by `/consent <id>`: the person it was put to, and nobody else
 * (INV-2977). Whether that person may answer the wait at all is the host's rule, applied after this (web/member-waits.ts).
 */
export function mayAnswerCard(addressee: string, presser: string | undefined): boolean {
  return presser !== undefined && presser === addressee;
}

export class WaitCards {
  private opened: PersonWaits<SentWaitCard> | undefined;
  /** Waits answered in the chat they were pushed to: the reply there has said so, so no second line follows. */
  private readonly here = new Set<string>();
  /** Pushes whose send has not come back yet, and the ending of one that ended meanwhile. */
  private readonly posting = new Map<string, CardEnding | undefined>();

  constructor(private readonly deps: WaitCardsDeps) {}

  private get ledger(): PersonWaits<SentWaitCard> {
    this.opened ??= this.deps.ledger();
    return this.opened;
  }

  /**
   * Puts a wait into a chat and writes down where it went: as a card when `post` is given (the door has buttons for
   * it), as `words` otherwise, into the thread that asked where the door can address one. A push that fails is logged
   * and leaves no record: the page shows the wait too, and there is nothing in the chat to bring up to date.
   */
  push(to: Addressed, wait: Drawn & { waitId: string; agentId: string }, post: (() => Promise<string | undefined>) | undefined, words: string): void {
    const { adapter, identity, chatKey } = to;
    const sending = post !== undefined
      ? post()
      : (chatKey !== undefined && adapter.sendToChat !== undefined ? adapter.sendToChat(chatKey, words) : adapter.send(identity, words)).then(() => undefined);
    this.posting.set(wait.waitId, undefined);
    void sending.then(
      handle => {
        const sent: SentWaitCard = { ...wait, at: new Date().toISOString(), adapter: adapter.name, identity, ...(chatKey !== undefined ? { chatKey } : {}), ...(handle !== undefined ? { handle } : {}) };
        const early = this.posting.get(wait.waitId);
        this.posting.delete(wait.waitId);
        if (early !== undefined) return this.redraw(sent, early);
        this.ledger.ask(sent);
        return undefined;
      },
      (error: unknown) => {
        this.posting.delete(wait.waitId);
        this.deps.log(`channel ${adapter.name}: ${wait.kind} ${wait.waitId} was not delivered to the chat (${detailOf(error)}); the app still shows it`);
      }
    );
  }

  /**
   * A consent request, to whoever can answer it from a chat. Buttons where the wire has them; the word path stays open
   * either way, because a person answering "允许" at a card is right, not wrong.
   */
  approval(to: Addressed, card: ApprovalCardState & { agentId: string }): void {
    const { agentId, ...drawn } = card;
    const post = to.adapter.postApprovalCard;
    const words = `${drawn.action !== undefined ? `${drawn.action}\n` : ""}${consentFallbackText(drawn.agentName, drawn.description)}${drawn.agentCase !== undefined ? `\n${drawn.agentCase}` : ""}`;
    this.push(to, { kind: "approval", waitId: drawn.approvalId, agentId, card: drawn }, post !== undefined ? () => post.call(to.adapter, to.identity, drawn, to.chatKey) : undefined, words);
  }

  /**
   * A question, to whoever was asked. With answers to choose from and a wire that has buttons, a card: one tap answers,
   * and the press goes through the same door as a typed reply. Otherwise words, which keep working either way.
   */
  question(to: Addressed, card: QuestionCardState & { questionId: string; agentId: string }): void {
    const { agentId, ...drawn } = card;
    const post = to.adapter.postQuestionCard;
    const choices = drawn.options.length > 0 ? `\n\n${drawn.options.map(option => `· ${option}`).join("\n")}` : "";
    const words = `${questionText(drawn.agentName, drawn.question, choices)}\n\n回复：/answer ${drawn.questionId} 你的答案`;
    this.push(to, { kind: "question", waitId: drawn.questionId, agentId, card: drawn }, post !== undefined && drawn.options.length > 0 ? () => post.call(to.adapter, to.identity, drawn, to.chatKey) : undefined, words);
  }

  /** The wait is being answered from the chat it was pushed to. Said before the answer is handed on, so the ending finds it. */
  answeringHere(waitId: string): void {
    if (this.ledger.get(waitId) !== undefined || this.posting.has(waitId)) this.here.add(waitId);
  }

  /** A refusal can be a line of text too. Only a settled consent consumes its reply address. */
  tryApproval(id: string, pushed: PushedApprovals, answer: () => string | undefined, stillWaiting: () => boolean) {
    this.answeringHere(id);
    try {
      const line = answer();
      if (stillWaiting()) return { settled: false, line };
      pushed.delete(id);
      return { settled: true, line };
    } finally {
      if (stillWaiting()) this.here.delete(id);
    }
  }

  answerApprovalText(
    adapter: string,
    message: WrittenAt & { text: string },
    pushed: PushedApprovals,
    pending: ReturnType<PushedApprovals["awaited"]>,
    answer: ((id: string, reply: ApprovalReply, identity: string) => string | undefined) | undefined
  ): string | undefined {
    const targeted = parseTargetedConsent(message.text);
    if (targeted === "usage") return chatCommand("consent").usage;
    if (targeted !== undefined) {
      const { id } = targeted;
      const sent = this.ledger.get(id);
      if (sent?.kind !== "approval" || sent.adapter !== adapter || !this.deps.waits("approval", id)) return CONSENT_GONE;
      // It still waits, for somebody else: said so, not that it ended (INV-2977).
      if (!mayAnswerCard(sent.identity, message.identity)) return tr("card.notYours", DEFAULT_LOCALE, { who: this.deps.personName?.(sent.identity) ?? tr("card.addressee") });
      if (sent.chatKey === undefined || sent.chatKey !== (message.threadKey ?? message.chatKey)) return CONSENT_GONE;
      pending = { approvalId: id, ended: false };
    }
    if (pending === undefined) return undefined;
    pushed.forgetEnded(message);
    const reply = targeted?.reply ?? parseApprovalReply(message.text);
    if (reply === undefined) return undefined;
    const { approvalId, ended } = pending;
    const result = this.tryApproval(approvalId, pushed, () => ended ? undefined : answer?.(approvalId, reply, message.identity),
      () => !ended && this.deps.waits("approval", approvalId));
    return result.line ??
      (targeted !== undefined ? CONSENT_GONE : "That consent is no longer waiting — it may have been answered from the app, or the turn moved on. Send the request again if it still needs doing.");
  }

  /** The wait ended. Its card, when one went into a chat, is brought up to date; a wait never pushed is nothing here. */
  ended(waitId: string, ending: CardEnding): void {
    if (this.posting.has(waitId)) {
      this.posting.set(waitId, ending);
      return;
    }
    const sent = this.ledger.get(waitId);
    if (sent === undefined) {
      this.here.delete(waitId);
      return;
    }
    this.ledger.end(waitId, ending.how === "allowed" ? { how: "answered", by: ending.by } : ending.how === "gone" ? { how: "withdrawn", why: "wait-failed", by: "host", reason: "ended while the host was not running" } : ending);
    void this.redraw(sent, ending);
  }

  /** Subscribes to the host's two settlements, so every ending of an approval or a question reaches `ended`. */
  follow(approvals: { on(listener: (settled: { approval: { id: string }; ending: ApprovalEnding }) => unknown): unknown }, questions: { on(listener: (settled: { question: { id: string }; ending: WaitEnding }) => unknown): unknown }): void {
    approvals.on(({ approval, ending }) => this.ended(approval.id, ending));
    questions.on(({ question, ending }) => this.ended(question.id, ending));
  }

  /**
   * A door came up: whatever it sent for a wait the host no longer has is redrawn as ended. That is a wait that ended
   * while the host was down, or before this door was connected; how it ended is not known here and is not guessed.
   */
  sweep(adapterName: string): void {
    for (const sent of this.ledger.list()) {
      if (sent.adapter === adapterName && !this.deps.waits(sent.kind, sent.waitId)) this.ended(sent.waitId, { how: "gone" });
    }
  }

  private async redraw(sent: SentWaitCard, ending: CardEnding): Promise<void> {
    const here = this.here.delete(sent.waitId);
    const drawn: Drawn = sent.kind === "approval" ? { kind: "approval", card: sent.card } : { kind: "question", card: sent.card };
    const ended: EndedWaitCard = { ...drawn, how: ending.how, mark: endingMark(ending, { here, personName: this.deps.personName }) };
    const adapter = this.deps.adapter(sent.adapter);
    if (adapter === undefined) {
      this.deps.log(`channel ${sent.adapter}: not connected, so the ${sent.kind} card for ${sent.waitId} stays as it was sent (${ended.mark})`);
      return;
    }
    if (sent.handle !== undefined && adapter.endWaitCard !== undefined) {
      try {
        await adapter.endWaitCard(sent.handle, ended);
      } catch (error) {
        this.deps.log(`channel ${adapter.name}: the ${sent.kind} card for ${sent.waitId} could not be redrawn as ended (${detailOf(error)}); it stays as sent, and a press on it is told it no longer waits`);
      }
      return;
    }
    if (here) return;
    try {
      if (sent.chatKey !== undefined && adapter.sendToChat !== undefined) await adapter.sendToChat(sent.chatKey, endedLine(ended));
      else await adapter.send(sent.identity, endedLine(ended));
    } catch (error) {
      this.deps.log(`channel ${adapter.name}: could not say in the chat that ${sent.kind} ${sent.waitId} ended (${detailOf(error)})`);
    }
  }
}
