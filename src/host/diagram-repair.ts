/**
 * A diagram looked over before it is delivered, and asked for again when it is wrong (docs/79 §14).
 *
 * The page draws what an agent wrote and the agent never sees it, so a line that runs out of its box is found by the
 * reader. Here the finished answer's drawings are checked (diagram-check.ts), and what is wrong goes back with how to fix it, as the
 * quote check and the file check send theirs back. Only the drawing is asked for, not the answer again: that is the shorter
 * call to pay for, and the words around it stay as they were.
 *
 * Nothing is spent on a sound drawing or an answer without one. After two rounds the best of what was written is
 * delivered: a line a little too long is better than no answer, and one the page cannot draw shows its source.
 */
import { diagramProblems } from "./diagram-check.ts";
import { diagramsIn, withDiagrams } from "./diagram.ts";

/** How often one turn may be asked again: each is one more call of the model. */
export const MAX_DIAGRAM_REPAIRS = 2;

const problemsIn = (text: string): string[][] => diagramsIn(text).map(diagramProblems);
const count = (problems: string[][]): number => problems.reduce((sum, one) => sum + one.length, 0);

/** One turn's drawings. `settle` every closing text; `ask` before delivering it. */
export class DiagramRepair {
  rounds = 0;
  /** The answer whose drawings were sent back, until the next closing text. */
  private draft: string | undefined;

  /** The answer a closing text stands for: itself, or, after a repair was asked for, the draft with its wrong drawings replaced. */
  settle(said: string): string {
    const draft = this.draft;
    if (draft === undefined) return said;
    this.draft = undefined;
    const fixed = diagramsIn(said), drawn = diagramsIn(draft), wrong = problemsIn(draft).flatMap((problems, at) => (problems.length > 0 ? [at] : []));
    // The whole answer given again, though only the drawing was asked for: that is the answer. A line about the fix is not.
    const prose = (text: string) => withDiagrams(text, () => "").trim().length;
    if (prose(said) > 80 && prose(said) * 2 >= prose(draft)) return said;
    const at = fixed.length === wrong.length ? wrong : fixed.length === drawn.length ? drawn.map((_, index) => index) : [];
    const next = withDiagrams(draft, (source, index) => (at.includes(index) ? fixed[at.indexOf(index)]! : source));
    return count(problemsIn(next)) < count(problemsIn(draft)) ? next : draft;
  }

  /** What to send back about this answer, or undefined when it can be delivered. */
  ask(answer: string): string | undefined {
    if (this.rounds >= MAX_DIAGRAM_REPAIRS) return undefined;
    const problems = problemsIn(answer), wrong = problems.flatMap((found, index) => (found.length > 0 ? [{ found, index }] : []));
    if (wrong.length === 0) return undefined;
    this.rounds += 1;
    this.draft = answer;
    const several = problems.length > 1;
    return [
      "The diagram in your answer would not show as you meant it:",
      ...wrong.flatMap(({ found, index }) => found.map(problem => `- ${several ? `Diagram ${index + 1}: ` : ""}${problem}`)),
      "",
      `Send back only the corrected \`svg\` code block${wrong.length > 1 ? "s, in the same order" : ""}, whole, and nothing else. The rest of your answer is kept as you wrote it, and the person has not seen it yet.`,
    ].join("\n");
  }
}
