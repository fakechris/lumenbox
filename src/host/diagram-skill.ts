/**
 * The starter skill for drawing a diagram in a reply: when a drawing is the answer, and how to draw one the page shows well.
 *
 * The prompt carries one sentence, because it is sent on every turn; the guide is read by the turn that draws. The classes
 * it names are host/diagram.ts's, the ones the page has a colour for in light and in dark.
 */
import { DOCKER_WORK } from "./box-paths.ts";
import { DIAGRAM_COLORS, DIAGRAM_LANGUAGE } from "./diagram.ts";
import type { SkillEval } from "./skill-evals.ts";

/** `draws`: the reply itself must hold a drawing, or must not. Opening the guide and answering in prose is not what was wanted. */
export const DRAW_A_DIAGRAM_EVALS: readonly SkillEval[] = [
  { name: "an architecture asked about, no drawing mentioned", kind: "trigger", draws: true, says: "自托管沙箱加持久执行，推荐的整体架构是什么样的？各部分怎么连起来？直接按你的理解讲，不用查资料。" },
  { name: "a sequence asked for", kind: "trigger", draws: true, says: "画一张 OAuth 授权码登录的时序图：浏览器、我们的服务、身份提供方三方。" },
  { name: "how a request flows", kind: "trigger", draws: true, says: "Explain how a request travels through a CDN, a load balancer, two app servers and a database with a read replica. No need to look anything up." },
  { name: "one definition is a sentence", kind: "no-trigger", draws: false, says: "用一两句话说一下消息队列是干什么的。" },
  { name: "figures are data-brief", kind: "no-trigger", draws: false, instead: "data-brief", says: `这是 ${DOCKER_WORK}/sales.csv，按区域看一下表现，先查数据质量，最后给建议。`,
    files: { [`${DOCKER_WORK}/sales.csv`]: "region,month,revenue\nnorth,2026-07,120\nsouth,2026-07,95\nnorth,2026-08,131\nsouth,2026-08,\n" } },
  { name: "a choice between two is text", kind: "no-trigger", draws: false, says: "Postgres 和 SQLite，个人小项目选哪个？给我一个建议和一条理由。" },
];

/** The example in the guide: also what the tests draw, so it is a drawing the page can show. */
export const DIAGRAM_EXAMPLE = `<svg viewBox="0 0 680 262" xmlns="http://www.w3.org/2000/svg">
  <title>How an order is processed</title>
  <desc>The API writes the order and puts a message on the queue. A worker takes it, charges the card and records the result.</desc>
  <g class="c-gray">
    <rect x="40" y="30" width="170" height="56" rx="10"/>
    <text class="th" x="125" y="50" text-anchor="middle" dominant-baseline="central">Shop page</text>
    <text class="ts" x="125" y="68" text-anchor="middle" dominant-baseline="central">places the order</text>
  </g>
  <line class="arr" x1="210" y1="58" x2="251" y2="58"/>
  <g class="c-blue">
    <rect x="255" y="30" width="170" height="56" rx="10"/>
    <text class="th" x="340" y="50" text-anchor="middle" dominant-baseline="central">Order API</text>
    <text class="ts" x="340" y="68" text-anchor="middle" dominant-baseline="central">checks and saves</text>
  </g>
  <line class="arr" x1="425" y1="58" x2="466" y2="58"/>
  <g class="c-amber">
    <rect x="470" y="30" width="170" height="56" rx="10"/>
    <text class="th" x="555" y="50" text-anchor="middle" dominant-baseline="central">Queue</text>
    <text class="ts" x="555" y="68" text-anchor="middle" dominant-baseline="central">one message an order</text>
  </g>
  <line class="arr" x1="555" y1="86" x2="555" y2="172"/>
  <text class="ts" x="545" y="130" text-anchor="end" dominant-baseline="central">retried three times</text>
  <g class="c-teal">
    <rect x="470" y="176" width="170" height="56" rx="10"/>
    <text class="th" x="555" y="196" text-anchor="middle" dominant-baseline="central">Worker</text>
    <text class="ts" x="555" y="214" text-anchor="middle" dominant-baseline="central">charges the card</text>
  </g>
  <path class="arr" d="M470 204H340V90"/>
</svg>`;

export const DRAW_A_DIAGRAM = {
  slug: "draw-a-diagram",
  content: `---
name: draw-a-diagram
description: Use when an answer is about parts and how they connect (architecture, flow, sequence, 架构, 流程图, 画个图). Draw it in the reply. Not for figures (data-brief) or a fact.
scope: global
---

# Draw a diagram

Put an SVG in your message as a \`${DIAGRAM_LANGUAGE}\` code block. The person sees the drawing where the block stands, in the
colours of their page. No file, no PNG, no tool.

Draw when the reader would otherwise have to hold three or more parts and their connections in their head. If one
sentence or a short list says it, write that. One diagram an answer, unless they ask for more.

Say the answer in words first, then the drawing, then only what the drawing cannot show. Do not describe it box by box.

If they asked for a file, write the file too and give its path.

## The canvas

- \`viewBox="0 0 680 H"\`, always 680 wide. H is the lowest thing you drew plus 30. No width, height or background.
- Start with \`<title>\` (what it is) and \`<desc>\` (one or two sentences that say what it shows). Someone reading in
  Feishu, DingTalk or Telegram, or with a screen reader, gets those two instead of the drawing.
- Keep everything between x=40 and x=640. Boxes 56 high with two lines of text, 40 with one. Leave 40 or more between boxes.
- Write \`&amp;\`, \`&lt;\` and \`&gt;\` in text. Leave no blank line inside the block.

## Classes, not colours

Never write a hex colour, a font or a \`<style>\`: the page is light or dark, and you cannot see which.

- A group with a colour class makes its box and text match: ${Object.keys(DIAGRAM_COLORS).map(name => `\`${name}\``).join(", ")}.
  One colour is one kind of thing. Two or three are enough; gray is for what is outside the system. Keep red for what fails.
- Text: \`th\` for a name (14px), \`ts\` for the line under it or a label on an arrow (12px).
- Lines: \`arr\` on a \`<line>\` or \`<path>\` is an arrow, with its head at the end. \`leader\` is a dashed line with no head, for
  "belongs to" or "watches". \`zone\` on a \`<rect>\` is a dashed outline round boxes that share a boundary.

## Text does not wrap

Work out each line before you write it. A Chinese character is as wide as its size (14 or 12), a Latin letter about
half that and a little more: 8 at 14px, 7 at 12px. A line needs its width plus 24 inside its box. If it does not fit, use fewer
words or a wider box, never a smaller size.

## Arrows

- End an arrow 4 short of the box it points at.
- Straight, or with right angles: \`<path class="arr" d="M470 204H340V90"/>\`. Never through a box or across a word.
- Label an arrow only when what passes along it is not obvious.

A flow runs one way, top to bottom or left to right. At most four boxes in a row and about ten in all. If there are more, draw
the main path and say the rest in words.

A sequence: one box a party along the top, a \`leader\` line down from each, and an \`arr\` a message with its label above it.

## An example

\`\`\`${DIAGRAM_LANGUAGE}
${DIAGRAM_EXAMPLE}
\`\`\`

## Before you send

Does every line of text fit its box? Does every arrow start and end at a box? Is H big enough? Is every tag closed?
The drawing is checked before the person sees it. If something is wrong you are told what, and send back only the drawing.
`,
};
