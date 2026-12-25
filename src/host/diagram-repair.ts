/**
 * A diagram looked over before it is delivered, and asked for again when it is wrong (docs/79 §14).
 *
 * The page draws what an agent wrote and the agent never sees it, so a line that runs out of its box is found by the
 * reader. Here the finished answer's drawings are checked (diagram-check.ts), and a wrong one is asked for again with how to fix it.
 *
 * It is a request of its own beside the turn, not one more round of it. The answer is finished: nothing that happens
 * here may run a tool, take the person's next message, or lose what was written. So the request carries the answer and
 * no tools, only a drawing is taken from what comes back, and a request that is refused, fails or takes too long
 * leaves the answer as it was. It is also the shorter call to pay for: not the conversation again.
 *
 * Nothing is spent on a sound drawing or an answer without one. After two requests the best of what was written is
 * delivered: a line a little too long is better than no answer, and one the page cannot draw shows its source.
 */
import { diagramProblems } from "./diagram-check.ts";
import { diagramsIn, withDiagrams } from "./diagram.ts";

/** How often one answer's drawings may be asked for again: each is one more call of the model. */
export const MAX_DIAGRAM_REPAIRS = 2;
/** How long one such request may keep a finished answer waiting. */
export const DIAGRAM_REPAIR_MS = 90_000;

const problemsIn = (text: string): string[][] => diagramsIn(text).map(diagramProblems);
const count = (problems: string[][]): number => problems.reduce((sum, one) => sum + one.length, 0);

/** What is asked: the answer, what is wrong with its drawings, and only those back. */
function request(answer: string, problems: string[][]): string {
  const wrong = problems.flatMap((found, index) => (found.length > 0 ? [{ found, index }] : []));
  return [
    "You wrote this answer:", "", "<answer>", answer, "</answer>", "",
    "The diagram in it would not show as you meant it:",
    ...wrong.flatMap(({ found, index }) => found.map(problem => `- ${problems.length > 1 ? `Diagram ${index + 1}: ` : ""}${problem}`)),
    "",
    `Send back only the corrected \`svg\` code block${wrong.length > 1 ? "s, in the same order" : ""}, whole, and nothing else. Keep what it shows, its words and its classes. The rest of the answer is kept as you wrote it.`,
  ].join("\n");
}

/** The answer with its wrong drawings replaced by the ones sent back, where that leaves less wrong. */
function mended(answer: string, problems: string[][], said: string): string {
  const fixed = diagramsIn(said), wrong = problems.flatMap((found, at) => (found.length > 0 ? [at] : []));
  const at = fixed.length === wrong.length ? wrong : fixed.length === problems.length ? problems.map((_, index) => index) : [];
  const next = withDiagrams(answer, (source, index) => (at.includes(index) ? fixed[at.indexOf(index)]! : source));
  return count(problemsIn(next)) < count(problems) ? next : answer;
}

/** The answer to deliver: itself, or with its drawings corrected. `ask` makes one request, or gives undefined when none can be made; `note` hears of each. */
export async function repairDiagrams(answer: string, ask: (prompt: string) => Promise<string> | undefined, note: (line: string) => void): Promise<string> {
  let best = answer;
  for (let round = 1; round <= MAX_DIAGRAM_REPAIRS; round++) {
    const problems = problemsIn(best);
    if (count(problems) === 0) return best;
    const asked = ask(request(best, problems));
    if (asked === undefined) return best;
    note(`diagram asked for again (${round}/${MAX_DIAGRAM_REPAIRS})`);
    try {
      best = mended(best, problems, await asked);
    } catch (error) {
      note(`the corrected diagram did not come: ${error instanceof Error ? error.message : String(error)}`);
      return best;
    }
  }
  return best;
}
