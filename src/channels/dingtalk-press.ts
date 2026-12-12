/**
 * A press on a DingTalk consent card by somebody who is not the person it was put to (INV-2977).
 *
 * Only the addressee answers a card (wait-cards.ts `mayAnswerCard`), whether it went to a member of the organisation or to an
 * outside contact in a group. Anybody else who presses it is told so, truthfully, and the group is not: a member of the
 * organisation privately, through the robot's one-to-one message; an outside contact, whom the robot cannot write to alone,
 * with one short line in the group naming who may answer, once per card however often it is pressed. Nobody is told to type
 * a command that would not work for them: the typed `/consent` fallback is only ever offered to the addressee.
 */

import { resolveLocale } from "../i18n/locale.ts";
import { tr } from "../i18n/messages.ts";
import { cardReplyWords } from "./dingtalk-wait-card.ts";
import { staffIdOf } from "./dingtalk-sender.ts";
import { mayAnswerCard } from "./wait-cards.ts";

const LOCALE = resolveLocale({ channelType: "dingtalk" });

/** What a press on a card the door has no live record of is answered with: a card from before a restart, or one that ended. */
export const unknownCardWords = (restored: boolean): string => restored
  ? "请先在审批卡所在的会话给机器人发一条消息再重试，或在应用中处理审批。"
  : "That consent is no longer waiting — it may have been answered from the app, or the turn moved on.";

/** What becomes of one press: handed on as an answer, told to the presser alone, said once in the group, or nothing more. */
export type CardPress =
  | { answer: true }
  | { answer: false; toPresser: { userId: string }; text: string }
  | { answer: false; toGroup: string }
  | { answer: false };

/** The names senders wrote under, so a line can say whom a card is for. Bounded: the newest 512. */
export class CardNames {
  private readonly names = new Map<string, string>();
  remember(identity: string, name: string): void {
    this.names.delete(identity);
    this.names.set(identity, name);
    if (this.names.size > 512) this.names.delete(this.names.keys().next().value!);
  }
  of(identity: string): string | undefined {
    return this.names.get(identity);
  }
}

export class CardPresses {
  /** Cards whose group has been told once who may answer them. */
  private readonly told = new Set<string>();

  constructor(private readonly door: string, private readonly names: CardNames) {}

  decide(press: { instanceId: string; presser: string | undefined }, card: { approvalId: string; identity: string }): CardPress {
    if (mayAnswerCard(card.identity, press.presser)) return { answer: true };
    const who = this.names.of(card.identity) ?? tr("card.addressee", LOCALE);
    const staff = staffIdOf(this.door, press.presser).userId;
    if (press.presser !== undefined && staff !== undefined) return { answer: false, toPresser: { userId: staff }, text: tr("card.notYours", LOCALE, { who }) };
    if (this.told.has(press.instanceId)) return { answer: false };
    this.told.add(press.instanceId);
    if (this.told.size > 512) this.told.delete(this.told.values().next().value!);
    // Who pressed is unknown: it may be the addressee, whose outside account has not written here yet. The words are for them alone.
    return { answer: false, toGroup: press.presser === undefined
      ? tr("card.unknownPresser", LOCALE, { who, words: cardReplyWords(card.approvalId) })
      : tr("card.onlyAddressee", LOCALE, { who }) };
  }
}
