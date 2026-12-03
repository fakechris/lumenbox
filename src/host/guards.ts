/**
 * Bounded runtime guards on how a person-opened turn may end (docs/31 layer 1e).
 *
 * The engine minds two things the prompt was asked to carry and could not: whether a verdict
 * about the world was reached with no tool touched, and whether a promise to act was made
 * with no action in the same response. Both references run guards of this kind — Grok Bot's
 * are structural (delivery owed, ack then silence), Hermes's textual (a trailing intent, an
 * intent-ack) — and both bound them: once or twice per turn, logged, the nudge kept out of
 * the durable record. So here.
 *
 * The incident these exist for, from Bob's transcript on 2026-09-0x: a person-opened turn,
 * zero tool calls, and "Qwen 没有 27B … GLM 目前公开到 4.x，没有 5.3-flash" — both released
 * two weeks earlier. The structural signal is the strong one: *no tool ran, and the reply
 * rules on a named, datable thing*. The phrases below are the weak one, kept in one file with
 * a test per phrase so they are tuned from the `[conduct]` log rather than argued about.
 *
 * `AGENTBOX_GUARDS=0` switches every guard off, for the ablation run R28 established.
 */

import { describeClaim, unmetClaim } from "./action-claims.ts";

/** Which guard fired, for the log and the counter. */
export type GuardReason = "verdict-without-check" | "offers-to-check" | "trailing-intent" | "claim-without-call" | "promise-without-wake";

/** How many times the guards may send the model back in one turn. Hermes: 2. */
export const MAX_GUARD_NUDGES = 2;

export function guardsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AGENTBOX_GUARDS !== "0";
}

/**
 * A ruling on the existence, currency or reality of a named thing.
 *
 * Deliberately narrow: "does not exist", "no such version", "not yet released", "only up to
 * 4.x", "you probably mean" — the shapes an answer from weights takes when the world moved.
 * Not "I don't know", which is honest and needs no tool.
 */
const VERDICT_PATTERNS: readonly RegExp[] = [
  /不存在|并不存在|没有这个|没有.{0,16}(型号|版本|模型|产品|规格)|尚未(发布|推出|公开)|还没有(发布|推出|公开)/u,
  /目前(公开|发布|最新|只)(到|有|是)/u,
  /(有水分|虚构|臆测|杜撰|编造|写错了|拼错了|应该是指|你可能(是)?指|你说的.{0,8}其实是)/u,
  /\b(does not|doesn't|did not|didn't) exist\b/i,
  /\bthere (is|was) no (such )?\b/i,
  /\bnot (yet )?(been )?(released|announced|public)\b/i,
  /\b(only|latest|current) (public )?(version|release)s? (is|are|go(es)? up to)\b/i,
  /\b(probably|likely|must) (mean|meant)\b/i,
  /\b(fictional|made[- ]up|a typo|inflated)\b/i,
];

/** An offer to use a tool instead of using it. */
const OFFER_PATTERNS: readonly RegExp[] = [
  /要不要我(现在|去|再|帮你|来|就)*(查|核|搜|看|翻|确认)/u,
  /需要的话我(就|去|再|可以|来|现在)*(查|核|搜|看|翻|确认)/u,
  /如果.{0,10}我(就|再|可以|马上|去|来|现在)*(查|核|搜|看|翻|确认)/u,
  /我可以(帮你|去|再)?(查|核实|核对|搜|翻|确认)一下/u,
  /(要|想)我(现在)?(开干|动手|开始)/u,
  /\b(want|would you like|shall I|should I|do you want) me to (check|verify|look|search|confirm|dig)/i,
  /\bI (can|could) (check|verify|look (it|that|this) up|search|confirm) (if|when|should) you\b/i,
  /\bif you('d| would) like,? I('ll| will| can) (check|verify|look|search)/i,
  /\blet me know if (you want|I should) (me to )?(check|verify|look|search)/i,
];

/** A short reply that ends by announcing a first-person action it did not take. */
const TRAILING_INTENT_PATTERNS: readonly RegExp[] = [
  /(我先|让我|我这就|我马上|我现在就|我去)[^。！？\n]{0,30}(查|核|搜|看|翻|读|跑|试|确认|验证)[^。！？\n]{0,12}[。！]?\s*$/u,
  /\b(let me|I'll|I will|I'm going to|I am going to)( now)? (check|verify|look|search|read|run|try|confirm|fetch|pull)[^.!?\n]{0,40}[.!]?\s*$/i,
];

const TRAILING_INTENT_MAX_CHARS = 400;

/**
 * A promise to come back in a later turn (INV-2652): "I'll look again on Friday", "构建完了告诉你".
 *
 * The trailing intent above is a promise about this response; this one is about a turn that does not
 * exist yet, and whether it ever will is a fact the host holds (wake-sources.ts), so the guard asks
 * it instead of trusting the sentence. `when` is what would bring that turn about: a clock, or
 * something outside finishing or answering.
 */
export interface CrossTurnPromise {
  /** The sentence that made it, as written. */
  text: string;
  when: "time" | "event";
}

/** Only the end of a reply is read: a plan laid out earlier in a long answer is the answer. */
const PROMISE_TAIL_CHARS = 600;

const EN_INTENT = /\b(?:I(?:'|’)ll|I will|I(?:'|’)m going to|I am going to|we(?:'|’)ll|we will|let me)\b/i;
const EN_ACT = "check|look|follow up|get back|circle back|come back|report|tell|let you know|update|ping|remind|revisit|review|send|share|confirm|post";
const EN_DAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)day";
const EN_TIME = new RegExp(
  `\\b(?:later|tomorrow|tonight|next (?:week|month|${EN_DAY})|(?:on|by|this|come|until) ${EN_DAY}|${EN_DAY} (?:morning|afternoon|evening)` +
    "|in (?:a|an|\\d+|two|three|a few|a couple of) (?:minute|hour|day|week)s?|by (?:eod|end of (?:the )?(?:day|week))|at \\d{1,2}(?::\\d{2})? ?(?:am|pm))\\b",
  "i"
);
/** Something outside finishing or answering. "Once you confirm" is not one: the person's next message is itself what wakes the agent. */
const EN_EVENT = /\b(?:when|once|after|as soon as|whenever|until)\b(?! (?:you|you(?:'|’)ve|you(?:'|’)re|we)\b)[^.!?\n]{2,60}?\b(?:finish|complet|done|ready|repl|respond|answer|land|merge|arriv|pass|end|hear|back|result|ship)/i;
const EN_STANDING = /\b(?:keep an eye|keep (?:you )?(?:posted|updated)|keep (?:watching|checking|monitoring)|follow up|get back to you|circle back)\b/i;

const ZH_ACT = "看(?!起来|上去|来|法|到|见)|查|跟进|告诉|通知|汇报|回复|提醒|同步|确认|处理|更新|反馈|复查|跟你说|发给";
const ZH_TELL = "告诉|通知|汇报|同步|反馈|跟你说|提醒你|回复你|发给你|联系你";
const ZH_TIME = "稍后|晚点|晚些|回头|过会儿?|之后|以后|到时候?|届时|明天|明早|后天|今晚|下周|下个?月|周[一二三四五六日天末]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|月底|\\d+\\s*(?:分钟|小时|天|周)后";
const ZH_PATTERNS: readonly { when: CrossTurnPromise["when"]; pattern: RegExp }[] = [
  // 等对方回复了我告诉你 / 等构建跑完再通知你 — but not 等你确认后, which the person's own next message answers.
  { when: "event", pattern: new RegExp(`(?:等|一旦|待)(?!你|您)[^。！？\\n]{1,24}?(?:后|完|好|了|回复|回信|答复|结束|出来|合并|通过)[^。！？\\n]{0,12}?(?:${ZH_ACT})`, "u") },
  // 构建完了告诉你 / 有结果第一时间同步你
  { when: "event", pattern: new RegExp(`(?:完成|跑完|完了|好了|结束|有结果|有消息|有进展|有回复)(?:了|后|之后|以后)?[，,]?\\s*我?(?:再|就|会|第一时间|马上|立刻)?[^。！？\\n]{0,6}?(?:${ZH_TELL})`, "u") },
  // 周五我再看一下这个 PR / 到时候告诉你 / 我明天再确认
  { when: "time", pattern: new RegExp(`(?:${ZH_TIME})[^。！？\\n]{0,12}?(?:(?:我|再|会(?!议)|给你|跟你|向你|帮你)[^。！？\\n]{0,10}?(?:${ZH_ACT})|(?:${ZH_TELL}))`, "u") },
  // 我会持续关注 / 我来盯着
  { when: "event", pattern: /我(?:会|来|再|继续)?[^。！？\n]{0,6}?(?:持续关注|继续关注|盯着|留意|跟进)/u },
];

/** The first cross-turn promise the end of a reply makes, or undefined. */
export function crossTurnPromise(text: string): CrossTurnPromise | undefined {
  const tail = text.trim().slice(-PROMISE_TAIL_CHARS);
  for (const raw of tail.split(/(?<=[.!?。！？])\s+|(?<=[。！？])|\n+/u)) {
    const sentence = raw.trim();
    // A question offers; a sentence about what is already done or set up is the claim guard's.
    if (sentence === "" || /[?？]$/.test(sentence) || /已经|\balready\b/i.test(sentence)) continue;
    const found = (when: CrossTurnPromise["when"]): CrossTurnPromise => ({ text: sentence.slice(0, 200), when });
    for (const { when, pattern } of ZH_PATTERNS) if (pattern.test(sentence)) return found(when);
    const intent = EN_INTENT.exec(sentence);
    if (intent === null) continue;
    if (EN_STANDING.test(sentence)) return found(EN_TIME.test(sentence) ? "time" : "event");
    if (!new RegExp(`\\b(?:${EN_ACT})\\b`, "i").test(sentence.slice(intent.index))) continue;
    if (EN_TIME.test(sentence)) return found("time");
    if (EN_EVENT.test(sentence)) return found("event");
  }
  return undefined;
}

export function verdictWithoutCheck(text: string): boolean {
  return VERDICT_PATTERNS.some(pattern => pattern.test(text));
}

export function offersToCheck(text: string): boolean {
  return OFFER_PATTERNS.some(pattern => pattern.test(text));
}

export function trailingIntent(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > TRAILING_INTENT_MAX_CHARS) return false;
  return TRAILING_INTENT_PATTERNS.some(pattern => pattern.test(trimmed));
}

/**
 * Which guard, if any, a final text trips.
 *
 * `wake.backs` says whether a promise about a later turn has a registered wake source behind it
 * (INV-2652, wake-sources.ts); absent, that family is off. `wake.personOpened: false` is a turn no
 * person opened, where only that family applies — the others are about a person being answered.
 *
 * `toolsThisTurn` names every tool the turn called, in order, for the claim guard (INV-779):
 * a completed-action claim ("已发送", "I've saved it") must be backed by a call of the matching
 * category in this turn. Checked after the three older guards, and regardless of the count —
 * a turn that read three files and then claims to have sent the email is the case it exists for.
 *
 * The structural condition comes first and is the only one that unlocks the verdict and
 * offer families: a turn that already used a tool has checked *something*, and a ruling
 * after evidence is the model's to make. The trailing-intent family applies regardless —
 * "I'll check now" with nothing following is wrong at any point in a turn.
 */
export function guardFor(
  text: string,
  toolCallsThisTurn: number,
  toolsThisTurn: readonly string[] = [],
  wake: { backs?: (promise: CrossTurnPromise) => boolean; personOpened?: boolean } = {}
): GuardReason | undefined {
  // A promise about a later turn is the host's to check, on any turn (INV-2652): a routine's or a
  // listener's reply can say "I'll look again Friday" too. One that is held is not then read as a
  // trailing intent — "I'll check tomorrow" with a reminder behind it is done, not left undone.
  const promise = wake.backs !== undefined ? crossTurnPromise(text) : undefined;
  if (promise !== undefined) return wake.backs!(promise) ? undefined : "promise-without-wake";
  if (wake.personOpened === false) return undefined;
  if (toolCallsThisTurn === 0) {
    if (verdictWithoutCheck(text)) return "verdict-without-check";
    if (offersToCheck(text)) return "offers-to-check";
  }
  if (trailingIntent(text)) return "trailing-intent";
  if (unmetClaim(text, toolsThisTurn) !== undefined) return "claim-without-call";
  return undefined;
}

/**
 * What the model is told, per reason. Not written to the durable record (Hermes's rule).
 * The claim guard names the claim it read, so `text` is what fired it.
 */
export function nudgeFor(reason: GuardReason, chinese: boolean, text = "", reminder = "Reminder"): string {
  switch (reason) {
    case "promise-without-wake": {
      const said = crossTurnPromise(text)?.text ?? text.trim().slice(0, 200);
      return chinese
        ? `[harness] 你说了“${said}”，但没有任何已登记的东西会在那时叫醒你：没有提醒、定时任务、带截止日的任务，也没有会回报的后台作业。` +
            `现在登记一个——调用 ${reminder}（action "set"，message 写到时要做的事，due 如 \`3d\` 或带时区的 ISO 时间；等的是外部的事，就定一个回来看的时间）——然后重新给出回复。` +
            "如果你并不打算自己回来，就改口说明，不要保留这句承诺。"
        : `[harness] You said "${said}", and nothing registered will wake you for it: no reminder, routine, task with a due date, or background job that reports back. ` +
            `Register one now — call ${reminder} (action "set", message: what to do then, due: e.g. \`3d\` or an ISO time with its offset; ` +
            "if you are waiting on something outside, a time to look again) — then give your reply again. " +
            "If you do not mean to come back on your own, say that instead and drop the promise.";
    }
    case "claim-without-call": {
      const claim = unmetClaim(text, []);
      const what = describeClaim(claim ?? "send", chinese);
      return chinese
        ? `[harness] 你说你已经${what}，但这一轮没有发生对应的工具调用。要么如实说明真实状态（还没做），要么先调用工具把它做了，再回复。不要重复刚才的话。`
        : `[harness] You said you have ${what}, but no call of that kind happened in this turn. Either state the real status (it has not been done), or do it first with a tool and then reply. Do not repeat what you just said.`;
    }
    case "verdict-without-check":
      return chinese
        ? "[harness] 你刚才对一个具体事物的存在、版本或真伪下了结论，但这一轮没有调用任何工具。你的权重和记忆是过去；先用工具（WebSearch 等）核实，再回答。不要重复刚才的话。"
        : "[harness] You ruled on whether a named thing exists, its version or its reality, and no tool ran this turn. Your weights and memory are the past; check it with a tool (WebSearch, for one) before answering. Do not repeat what you just said.";
    case "offers-to-check":
      return chinese
        ? "[harness] 你在问要不要查，而不是去查。你持有工具，不需要征求许可：现在就调用工具核实，然后把结果告诉对方。"
        : "[harness] You offered to check instead of checking. You hold the tools and need no permission: call them now, then report what you found.";
    case "trailing-intent":
      return chinese
        ? "[harness] 你说你要去做，但这条回复里没有任何工具调用。就在这一条里做：发出对应的调用。"
        : "[harness] You said you would act, and this response contains no tool call. Do it in this response: issue the call.";
    default:
      return "[harness] Act, do not describe acting.";
  }
}

/** What Grok Bot calls a closing send: the tools ran, but the person is still waiting for the result. */
export function closingNudge(chinese: boolean, acknowledged: boolean): string {
  if (!acknowledged) return chinese
    ? "[harness] 工具已运行，但你还没有回复对方。请根据已有的工具结果直接回复，不要重复已完成的调用。"
    : "[harness] The tools ran, but you have not replied to the person. Use the results already provided to answer them now without repeating completed calls.";
  return chinese
    ? "[harness] 你开头向对方打了招呼，然后跑了工具，最后什么都没说。对方最后看到的只有那句招呼。现在把结果告诉他们——短一点也行，但必须是结果。"
    : "[harness] You acknowledged the person, ran tools, and ended without a word. The last thing they saw is the acknowledgement. Deliver the result now — short is fine, but it must be the result.";
}

/** Whether a text reads as Chinese: enough CJK to decide which nudge to write. */
export function readsAsChinese(text: string): boolean {
  const cjk = (text.match(/[一-鿿]/g) ?? []).length;
  return cjk >= 8 || (cjk > 0 && cjk * 4 >= text.replace(/\s/g, "").length);
}
