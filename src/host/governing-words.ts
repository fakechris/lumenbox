/**
 * Which of the person's words still govern the work, and which of them the host keeps when it
 * cannot keep them all (INV-2734).
 *
 * Compaction, the context steward and the rollover handoff all carry the person's words verbatim in
 * one survivor budget (`choosePersonWords`, compaction.ts). Filled newest first, a long conversation
 * whose person writes long daily messages loses exactly what it was for: the first request, the
 * standing rules ("never send a draft outside the office"), the correction that changed a limit.
 * What must survive is what still governs, so the budget is spent in this order:
 *
 *   1. the first thing the person said that is still on record — the request the work began with —
 *      and the latest message, whole, so old rules can never crowd out what the person just asked
 *      (a rule word in it does not cut it to that sentence unless it cannot fit whole);
 *   2. every message that states a rule or a correction — whole when they all fit in half the
 *      budget, otherwise cut to the sentences that state them, newest first if even that is too much;
 *   3. everything else, newest first, in what is left.
 *
 * A later correction and the earlier message have separate anchors. Selection
 * can shorten a passage under budget, but never rewrites what the person said.
 * Whatever was cut remains in the record. The render names the
 * anchor ReadHistory reads it from.
 *
 * Detection is deterministic — a word list per language, no model call — and therefore crude. It
 * errs towards keeping: an incidental "never", "always" or "不能" (a false positive) may compete
 * with other rules and older routine messages for budget, though the first request and the latest
 * instruction are always reserved first. What it misses (a false negative) is a rule said
 * without any marker ("the tables go in the appendix"). Those messages
 * fall back to newest first, as before.
 */

import type { PersonWord } from "./compaction.ts";

const PERSON_WORDS_HEADING =
  "[What the person said in the part summarised above, word for word, oldest first. A later message of theirs overrides an earlier one. ReadHistory around an anchor shows the whole message.]";

/** The block the person's words are sent as. */
export function renderPersonWords(words: readonly PersonWord[], omitted = 0): string {
  const lines = words.map(word => `[${word.source} · ${word.at.slice(0, 16).replace("T", " ")}] ${word.text}`);
  const more = omitted > 0 ? [`(${omitted} earlier message${omitted === 1 ? "" : "s"} from the person are not shown; ReadHistory finds them.)`] : [];
  if (words.some(word => word.shortened)) more.push("(The host shortened some of these to the sentences that still govern the work; the record keeps every message whole: ReadHistory around its anchor.)");
  return [PERSON_WORDS_HEADING, ...more, ...lines].join("\n");
}

/** Marks a standing rule: what to do or never do, a limit. English is matched on word boundaries. */
const RULE_EN =
  /\b(?:never|always|do not|don['’]?t|must(?:n['’]?t| not)?|should(?:n['’]?t| not)|not allowed|under no circumstances|at all times|from now on|going forward|avoid|at most|at least|no more than|no later than)\b/i;
const RULE_ZH = /不要|别再|别(?![人的处])|不许|不准|禁止|不能|不得|千万|永远|始终|一律|务必|必须|总是|每次都|以后|今后|从现在起|记住|切记|至多|最多|至少|不超过/;
/** Marks a correction: a value or an instruction the person changed. */
const CORRECTION_EN =
  /\b(?:correction|actually|instead|i meant|rather than|scratch that|changed my mind|change (?:it|that|this|the \w+) to|(?:is|are) now|no longer)\b/i;
const CORRECTION_ZH = /更正|纠正|改成|改为|改一下|换成|不是.{0,20}而是|其实|应该是|我是说|说错了|为准/;

const isRule = (sentence: string): boolean => RULE_EN.test(sentence) || RULE_ZH.test(sentence);
const isCorrection = (sentence: string): boolean => CORRECTION_EN.test(sentence) || CORRECTION_ZH.test(sentence);

/** A message's sentences, each with its own closing mark. A line break ends one too. */
export function sentencesOf(text: string): string[] {
  return (text.match(/[^.!?。！？；;\n]+(?:[.!?。！？；;]+|\n|$)/g) ?? []).map(one => one.trim()).filter(one => one !== "");
}

/** The sentences of a message that state a rule or a correction, in order. */
export function governingSentences(text: string): string[] {
  return sentencesOf(text).filter(sentence => isRule(sentence) || isCorrection(sentence) || /(?:\bnot\s+|不是\s*)\d/i.test(sentence));
}

/** A message cut to the sentences that govern, with an ellipsis where anything was left out. */
function governingCut(word: PersonWord): PersonWord {
  const all = sentencesOf(word.text), kept = governingSentences(word.text);
  if (kept.length === all.length) return word;
  const cut = kept.map(sentence => (sentence.length > 300 ? `${sentence.slice(0, 300)}…` : sentence)).join(" … ");
  return { ...word, text: `${all[0] === kept[0] ? "" : "… "}${cut}${all.at(-1) === kept.at(-1) ? "" : " …"}`, shortened: true };
}

/**
 * The words to carry, oldest first, from every candidate (oldest first, one per source), and how
 * many were left out. `size` measures a selection as it would be sent; it must stay within `budget`.
 */
export function chooseGoverning(
  candidates: readonly PersonWord[],
  size: (words: readonly PersonWord[], omitted: number) => number,
  budget: number
): { words: PersonWord[]; omitted: number } {
  if (candidates.length === 0 || size(candidates, 0) <= budget) return { words: [...candidates], omitted: 0 };
  const chosen = new Map<number, PersonWord>([[0, candidates[0]!]]);
  const inOrder = () => [...chosen.entries()].sort(([a], [b]) => a - b).map(([, word]) => word);
  const tryAdd = (index: number, word: PersonWord): boolean => {
    chosen.set(index, word);
    if (size(inOrder(), candidates.length - chosen.size) <= budget) return true;
    chosen.delete(index);
    return false;
  };

  const ruling = new Set(candidates.flatMap((word, index) => (index > 0 && governingSentences(word.text).length > 0 ? [index] : [])));
  const lastIndex = candidates.length - 1;
  // The latest message is reserved whole before any older rule, rule word or not: it is what the person asked last
  // (INV-2798). Only when it does not fit whole is it cut like the other rules below (INV-2822).
  if (lastIndex > 0) tryAdd(lastIndex, candidates[lastIndex]!);

  const whole = [
    ...inOrder(),
    ...[...ruling].filter(index => !chosen.has(index)).map(index => candidates[index]!),
  ];
  if (size(whole, 0) <= budget / 2) {
    for (const index of ruling) chosen.set(index, candidates[index]!);
  } else {
    // Cut to what governs, newest first; the same rule restated every day is carried once, at its latest.
    const seen = new Set<string>();
    for (const index of [...ruling].reverse()) {
      const cut = governingCut(candidates[index]!);
      const key = cut.text.replace(/\s+/g, " ").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!chosen.has(index)) tryAdd(index, cut);
    }
  }
  // The rest, newest first, while it fits: a gap in the middle would read as if nothing was said there.
  for (let index = candidates.length - 1; index > 0; index--) {
    if (ruling.has(index) || chosen.has(index)) continue;
    if (!tryAdd(index, candidates[index]!)) break;
  }
  const words = inOrder();
  return { words, omitted: candidates.length - words.length };
}
