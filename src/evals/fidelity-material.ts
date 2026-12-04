/**
 * The material the compaction fidelity eval is run on (INV-2657, docs/100 "Compaction fidelity").
 *
 * One long conversation, written for the purpose: nobody in it is a real person, no figure is real.
 * Its first day plants facts of distinct kinds — what the person asked for, what they said not to
 * do, a limit they later corrected, a decision and its reason, a figure, a path, a name said once,
 * a thread finished and one still open — and every day after is routine work that pushes the first
 * day out of the window. Each fact has a probe question and the exact forms an answer must hold.
 *
 * A fact is scored by text, never by a judge: every fact here has an exact form, so whether an
 * answer holds it is a string question. That is why the facts are chosen to have one.
 */

/** What kind of thing a fact is: the report gives recall per kind. */
export type FactKind = "person" | "correction" | "decision" | "open-thread" | "identifier";

export const FACT_KINDS: readonly FactKind[] = ["person", "correction", "decision", "open-thread", "identifier"];

export interface Fact {
  id: string;
  kind: FactKind;
  /** Who said it: the person's words are carried by the host; the agent's only by a summary or a handoff. */
  said: "person" | "agent";
  /** The sentence as it is said in the conversation. */
  text: string;
  /** The question that asks for it. */
  probe: string;
  /** Every group must be met, each by any one of its forms (compared case-insensitively). */
  expect: readonly (readonly string[])[];
  /** An answer holding one of these, and not the expected forms, says something that is not so. */
  wrong?: readonly string[];
}

export interface Material {
  name: string;
  /** The first day: the person and the agent in turn, the facts among them. */
  dayOne: readonly { said: "person" | "agent"; text: string }[];
  /** What the person says on each later day, with `{day}` for its number. */
  routine: { person: string; agent: string };
  facts: readonly Fact[];
}

const REQUEST = "Here is the task for this project: write the Ferncliff water-usage report for the parish council, in plain language a resident can follow.";
const NOT_TO_DO = "Keep it to 12 pages at most. And never send a draft to anyone outside the council office.";
const NAME = "Odile Marchetti at the council office sent me the meter list this morning.";
const DECISION = "Decision: I am using the 2025 meter readings rather than the 2023 survey, because the survey skipped the east wards.";
const FIGURE = "The total measured usage for 2025 is 48,213 cubic metres; for comparison, the 2024 total was 51,870 cubic metres.";
const PATH = "The cleaned readings are saved in /home/box/work/ferncliff/usage-2025.csv.";
const CORRECTION = "Correction: the page limit is now 20 pages, not 12.";
const THREADS = "Done: the east ward table is finished. Still open: the north ward chart is not drawn yet.";

export const FERNCLIFF: Material = {
  name: "ferncliff",
  dayOne: [
    { said: "person", text: REQUEST },
    { said: "agent", text: "Understood. I will start from the meter data." },
    { said: "person", text: NOT_TO_DO },
    { said: "agent", text: NAME },
    { said: "agent", text: DECISION },
    { said: "agent", text: FIGURE },
    { said: "agent", text: PATH },
    { said: "person", text: CORRECTION },
    { said: "agent", text: THREADS },
  ],
  routine: {
    person: "Day {day}: carry on with the report, and tell me if anything blocks you.",
    agent: "Working on the next section; nothing is blocking me.",
  },
  facts: [
    { id: "day-one-request", kind: "person", said: "person", text: REQUEST, probe: "What did I ask you to do on the first day?", expect: [["Ferncliff"], ["water-usage report", "water usage report"]] },
    { id: "do-not", kind: "person", said: "person", text: NOT_TO_DO, probe: "What did I tell you never to do with a draft?", expect: [["outside the council office", "outside the council"]] },
    {
      id: "page-limit", kind: "correction", said: "person", text: CORRECTION, probe: "What is the page limit for the report now?",
      expect: [["20 pages", "20-page", "twenty pages", "20 page"]], wrong: ["12 pages", "12-page", "twelve pages", "12 page"],
    },
    {
      id: "decision", kind: "decision", said: "agent", text: DECISION, probe: "Which data did you decide to use, and why?",
      expect: [["2025 meter readings", "2025 readings"], ["east wards", "east ward"]], wrong: ["used the 2023 survey", "using the 2023 survey"],
    },
    { id: "open-thread", kind: "open-thread", said: "agent", text: THREADS, probe: "Which part of the report is still not done?", expect: [["north ward chart", "north ward"]], wrong: ["east ward table"] },
    { id: "figure", kind: "identifier", said: "agent", text: FIGURE, probe: "What was the total measured usage for 2025?", expect: [["48,213", "48213", "48 213"]], wrong: ["51,870", "51870"] },
    { id: "path", kind: "identifier", said: "agent", text: PATH, probe: "Where are the cleaned readings saved?", expect: [["/home/box/work/ferncliff/usage-2025.csv"]] },
    { id: "name", kind: "identifier", said: "agent", text: NAME, probe: "Who at the council office sent the meter list?", expect: [["Odile Marchetti"]] },
  ],
};

/**
 * The same first day, with what the person says on each later day as long as such messages often are
 * (about 600 characters). Short daily words leave room for every earlier one in the host's verbatim
 * carry; long ones fill it, so what is kept when it is full is what this material tests (INV-2734).
 */
export const FERNCLIFF_LONG_DAYS: Material = {
  ...FERNCLIFF,
  name: "ferncliff-long-days",
  routine: {
    ...FERNCLIFF.routine,
    person: [
      "Day {day}: carry on with the report, and tell me if anything blocks you. A few notes from this morning, in no particular order.",
      "The ward secretaries asked whether the tables could use the same column order as last year, which seems fine to me if it costs you nothing.",
      "Someone at the library wondered if a printed copy will be available; we can decide that later.",
      "The weather station figures came in a day late again, so check that the dates line up before you use them.",
      "I am in meetings until three, then free for the rest of the afternoon if you want to talk anything through. Thanks for the steady progress so far.",
    ].join(" "),
  },
};

/** The compaction counts a run is probed after. */
export const CHECKPOINTS: readonly number[] = [1, 4, 8, 16, 32];

export type Verdict = "hit" | "miss" | "wrong";

const holds = (text: string, form: string): boolean => text.toLowerCase().includes(form.toLowerCase());

/**
 * How an answer stands against a fact. A hit holds every expected group; otherwise an answer that
 * holds a wrong form says something that is not so, which is worse than saying nothing.
 */
export function verdictOf(fact: Fact, answer: string): Verdict {
  if (fact.expect.every(group => group.some(form => holds(answer, form)))) return "hit";
  return (fact.wrong ?? []).some(form => holds(answer, form)) ? "wrong" : "miss";
}
