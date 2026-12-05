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
 *   1. the first thing the person said that is still on record — the request the work began with;
 *   2. every message that states a rule or a correction — whole when they all fit in half the
 *      budget, otherwise cut to the sentences that state them, newest first if even that is too much;
 *   3. everything else, newest first, in what is left.
 *
 * A value an explicit correction replaced ("20 pages, not 12") is taken out of every earlier
 * message first and the correction's anchor put in its place, so the superseded value is not
 * carried as if it still held. Whatever is cut or left out is still in the record, which is append-only;
 * the render says so and names the anchor ReadHistory reads it from.
 *
 * Detection is deterministic — a word list per language, no model call — and therefore crude. It
 * errs towards keeping: an incidental "never" or "不能" (a false positive) only costs room that
 * would have gone to an older routine message. What it misses (a false negative) is a rule said
 * without any marker ("the tables go in the appendix"), a correction that does not say what it
 * replaces, and a superseded value that is not a number followed by the same unit; those messages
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
  return sentencesOf(text).filter(sentence => isRule(sentence) || isCorrection(sentence) || replacedBy(sentence) !== undefined);
}

/** A message cut to the sentences that govern, with an ellipsis where anything was left out. */
function governingCut(word: PersonWord): PersonWord {
  const all = sentencesOf(word.text), kept = governingSentences(word.text);
  if (kept.length === all.length) return word;
  const cut = kept.map(sentence => (sentence.length > 300 ? `${sentence.slice(0, 300)}…` : sentence)).join(" … ");
  return { ...word, text: `${all[0] === kept[0] ? "" : "… "}${cut}${all.at(-1) === kept.at(-1) ? "" : " …"}`, shortened: true };
}

/** The unit after a number: "pages" in "20 pages", "页" in "20页". Lower case, a plural `s` dropped. */
const unitAfter = (text: string, at: number): string | undefined => {
  const unit = /^[\s-]*([a-z]+|[一-鿿])/i.exec(text.slice(at))?.[1]?.toLowerCase();
  return unit === undefined ? undefined : unit.replace(/(?<=[a-z]{3})s$/, "");
};

/**
 * What an explicit correction replaced: the old number it names ("not 12", "instead of 12", "不是12",
 * "12改成", or "from 12 to" in a sentence already marked as a correction) and the unit the new value
 * is in ("20 pages"). Without both, nothing is replaced.
 */
function replacedBy(sentence: string): { old: string; unit: string } | undefined {
  const old = /\b(?:not|instead of|rather than|no longer)\s+(\d+(?:\.\d+)?)(?!\.?\d)/i.exec(sentence)?.[1]
    ?? (isCorrection(sentence) ? /\bfrom\s+(\d+(?:\.\d+)?)\s+to\b/i.exec(sentence)?.[1] : undefined)
    ?? /(?:不是|而非|不再是)\s*(\d+(?:\.\d+)?)/.exec(sentence)?.[1]
    ?? /(\d+(?:\.\d+)?)\s*[一-鿿]?\s*(?:改成|改为|换成)/.exec(sentence)?.[1];
  if (old === undefined) return undefined;
  for (const number of sentence.matchAll(/\d+(?:\.\d+)?/g)) {
    if (number[0] === old) continue;
    const unit = unitAfter(sentence, number.index + number[0].length);
    if (unit !== undefined) return { old, unit };
  }
  return undefined;
}

/** Earlier words with each value an explicit later correction replaced swapped for that correction's anchor. */
function withoutSuperseded(words: readonly PersonWord[]): PersonWord[] {
  const out = [...words];
  words.forEach((correction, at) => {
    for (const replaced of sentencesOf(correction.text).map(replacedBy)) {
      if (replaced === undefined) continue;
      const stale = new RegExp(`(?<![\\d.])${replaced.old.replace(".", "\\.")}(?!\\.?\\d)[\\s-]*(?:[a-z]+|[一-鿿])`, "gi");
      for (let index = 0; index < at; index++) {
        const word = out[index]!;
        const text = word.text.replace(stale, value => (unitAfter(value, replaced.old.length) === replaced.unit ? `[corrected later, at ${correction.source}]` : value));
        if (text !== word.text) out[index] = { ...word, text, shortened: true };
      }
    }
  });
  return out;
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
  candidates = withoutSuperseded(candidates);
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
  const whole = [candidates[0]!, ...[...ruling].map(index => candidates[index]!)];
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
      tryAdd(index, cut);
    }
  }
  // The rest, newest first, while it fits: a gap in the middle would read as if nothing was said there.
  for (let index = candidates.length - 1; index > 0; index--) {
    if (ruling.has(index)) continue;
    if (!tryAdd(index, candidates[index]!)) break;
  }
  const words = inOrder();
  return { words, omitted: candidates.length - words.length };
}
