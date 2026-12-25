/** A diagram is looked over before it is delivered: what is found, what is left alone, and what one turn does about it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { diagramProblems } from "./diagram-check.ts";
import { MAX_DIAGRAM_REPAIRS, repairDiagrams } from "./diagram-repair.ts";
import { DIAGRAM_EXAMPLE } from "./diagram-skill.ts";
import { runEpisode } from "./scenario.ts";
import { DEFAULT_TURN_BUDGET } from "./turn-budget.ts";
import { starterSkillsWithEvals } from "./starter-skills.ts";

const svg = (inside: string, view = "0 0 680 120") => `<svg viewBox="${view}">${inside}</svg>`;
const box = (words: string, more = "") => svg(`<g class="c-blue"><rect x="40" y="30" width="160" height="56"/><text class="th" x="120" y="58" text-anchor="middle"${more}>${words}</text></g>`);
const only = (source: string): string => { const found = diagramProblems(source); assert.equal(found.length, 1, JSON.stringify(found)); return found[0]!; };

test("a drawing the page would lose part of is named with what mends it", () => {
  assert.match(only('<svg viewBox="0 0 680 90"><rect'), /stops before `<\/svg>`/);
  assert.match(only(svg('<rect x="1" y="1" width="9" height="9"><text>x</text>')), /`<\/svg>` comes where `<rect>` is still open/, "everything after an unclosed shape is not drawn");
  assert.match(only(svg("<g><text>x</g></text>")), /`<\/g>` comes where `<text>` is still open/);
  assert.match(only(svg("<text>one<br/>two</text>")), /`<br>` is HTML/);
  assert.match(only(svg('<rect fill="red x="1"/>')), /never ends/);
  assert.match(only("<svg><rect/></svg>"), /needs its size/);
  assert.match(only(`${svg("")}${svg("")}`), /one `<svg>`/);
  assert.match(only(svg('<rect x="40" y="90" width="80" height="56"/>')), /goes down to y=146 and the canvas ends at 120.*176 high/);
  assert.match(only(svg('<rect x="40" y="-50" width="160" height="30"/><text x="120" y="-35" text-anchor="middle">API</text>')), /starts at y=-50 and the canvas at 0/);
  assert.match(only(svg('<rect x="600" y="9" width="120" height="56"/>')), /from x=600 to 720, past the canvas \(0 to 680\)/);
});

test("words that run past their box are named with the numbers, however the drawing places them", () => {
  assert.match(only(box("Durable orchestration and checkpoint layer")), /"Durable orchestration an…" is about \d+ wide and runs past its box \(x 40 to 200\)/);
  assert.match(only(box("持久编排层与检查点与重试策略")), /about 196 wide/, "fourteen characters of 14");
  assert.match(only(svg('<g transform="translate(300,20)" font-size="12"><rect width="60" height="30"/><text x="6" y="15">Session events</text></g>')), /\(x 300 to 360\)/);
  assert.match(only(svg('<rect x="40" y="10" width="90" height="60"/><text x="50" y="30"><tspan x="50">short</tspan><tspan x="50" dy="16">a much longer second line</tspan></text>')), /"a much longer second/);
  assert.match(only(svg('<text x="600" y="40">an arrow label out here</text>')), /runs past its canvas/);
});

test("a sound drawing is left alone, and so is what cannot be judged from the source", () => {
  assert.deepEqual(diagramProblems(DIAGRAM_EXAMPLE), []);
  for (const sound of [
    box("Order API"), box("Durable 编排层"), box("R&amp;D &lt;team&gt;"),
    box("Checkpoint and retry x"), // about as wide as its box: inside what the estimate can be off by
    box("Durable orchestration and checkpoint layer", ' transform="rotate(-90 120 58)"'), box("Durable orchestration and checkpoint layer", ' textLength="140"'),
    svg('<!-- a <b> --><defs><marker id="a"><polygon points="0 0 900 0 900 900"/></marker></defs><rect width="9" height="9"/>'),
    `<?xml version="1.0"?>\n${svg('<path class="arr" d="M1 1H9"/><text x="9" y="9">a < b</text>')}`,
    svg('<foreignObject width="90" height="20"><div>x</div></foreignObject>'),
  ]) assert.deepEqual(diagramProblems(sound), [], sound);
});

const block = (source: string) => `\`\`\`svg\n${source}\n\`\`\``;
const WRONG = box("Durable orchestration and checkpoint layer"), RIGHT = box("Durable layer");

/** Repairs with these answers, one a request; an Error is a request that failed, undefined one that could not be made. */
async function repairedWith(answer: string, ...replies: (string | Error | undefined)[]): Promise<{ text: string; asked: string[] }> {
  const asked: string[] = [];
  const text = await repairDiagrams(answer, prompt => {
    const reply = replies[asked.push(prompt) - 1];
    return reply === undefined ? undefined : reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
  }, () => {});
  return { text, asked };
}

test("the corrected drawing takes the wrong one's place and the words stay", async () => {
  const draft = `Four parts.\n\n${block(DIAGRAM_EXAMPLE)}\n\nThen:\n\n${block(WRONG)}\n\nDone.`;
  const one = await repairedWith(draft, `Here it is:\n${block(RIGHT)}`);
  assert.equal(one.text, draft.replace(WRONG, RIGHT));
  assert.equal(one.asked.length, 1, "and once it is right nothing more is asked");
  assert.match(one.asked[0]!, /<answer>\nFour parts[\s\S]*- Diagram 2: "Durable orch[\s\S]*only the corrected `svg` code block, whole, and nothing else/);
  assert.equal((await repairedWith(draft, `${"The whole answer, given again in other words. ".repeat(5)}\n\n${block(DIAGRAM_EXAMPLE)}\n\n${block(RIGHT)}`)).text, draft.replace(WRONG, RIGHT), "only drawings are taken");
  assert.equal((await repairedWith("Two parts.\n\n```svg\n<svg viewBox=\"0 0 680 90\"><rect", block(RIGHT))).text, `Two parts.\n\n${block(RIGHT)}`);
  assert.deepEqual((await repairedWith(`${block(RIGHT)}\n\nSound.`)).asked, []);
});

test("a finished answer is never lost to a correction that is refused, fails, does no better or cannot be made", async () => {
  const draft = `Two parts.\n\n${block(WRONG)}\n\nDone.`;
  for (const replies of [
    [block("<svg><rect></svg>"), "I cannot see what is wrong. ".repeat(12)],
    [""], [new Error("overloaded")], [undefined],
  ]) assert.equal((await repairedWith(draft, ...replies)).text, draft, String(replies));
  assert.equal((await repairedWith(draft, "", "", block(RIGHT))).asked.length, MAX_DIAGRAM_REPAIRS);
});

test("one turn: a wrong drawing costs one more call, without tools, and the person reads one answer; a right one costs nothing", async () => {
  for (const [first, budget, calls, last] of [[WRONG, undefined, 2, RIGHT], [RIGHT, undefined, 1, RIGHT], [WRONG, 1, 1, WRONG]] as const) {
    const asked: { text: string; tools: number }[] = [];
    let made = 0;
    const episode = await runEpisode({
      team: [{ name: "Ada" }], says: ["How do the parts connect?"],
      ...(budget !== undefined ? { turnBudget: { ...DEFAULT_TURN_BUDGET, calls: budget } } : {}),
      script: ({ messages, offered }) => {
        made += 1;
        if (made === 1) return { say: `Two parts.\n\n${block(first)}\n\nThat is all.` };
        asked.push({ text: JSON.stringify(messages), tools: offered.length });
        return { say: block(RIGHT) };
      },
    });
    try {
      assert.equal(made, calls);
      const reply = `Two parts.\n\n${block(last)}\n\nThat is all.`;
      const agent = episode.registry.list()[0]!, said = (episode.registry.readTranscript(agent.id) as { role?: string; text?: string }[]).filter(entry => entry.role === "assistant");
      assert.deepEqual(said.map(entry => entry.text), [reply], "one answer, on the record and to the person");
      if (calls === 2) { assert.match(asked[0]!.text, /runs past its box/); assert.equal(asked[0]!.tools, 0); assert.doesNotMatch(asked[0]!.text, /How do the parts connect/, "not the conversation again"); }
    } finally { episode.cleanup(); }
  }
});

test("the guide says what the check holds a drawing to", () => {
  const guide = starterSkillsWithEvals().find(skill => skill.slug === "draw-a-diagram")!.content;
  assert.match(guide, /Text does not wrap/);
  assert.match(guide, /is checked before the person sees it/);
});
