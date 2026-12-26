/**
 * What the host tells the model in one request, read back as one text, and what was said without it.
 *
 * The changing half of the prompt rides the messages: a whole tier once, then what changed
 * (host-context.ts). A script or a test that asks what an agent was told, or what a person said,
 * asks here and not where it stood.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { WHOLE } from "../host-context.ts";

type Request = Pick<Anthropic.MessageCreateParams, "system" | "messages">;

const BLOCK = /\n*<host_context>\n([\s\S]*?)\n<\/host_context>/g;
/** A tier cut at its headings: what a later change replaces, or says is gone, is named by them. */
const cut = (tier: string) => tier.split(/\n+---\n+|\n+(?=#+ )/).map(part => part.trim()).filter(Boolean);
const nameOf = (part: string) => /^#+ (.+)$/m.exec(part)?.[1]?.trim() ?? part.split("\n")[0]!.slice(0, 60);

/** The system prompt, then the host's context in force: the newest whole tier, with every later change applied. */
export function toldBy({ system, messages }: Request): string {
  const texts = messages.flatMap(({ content }) => typeof content === "string" ? [content]
    : (content as Anthropic.ContentBlockParam[]).flatMap(block => (block.type === "text" ? [block.text] : [])));
  let parts: string[] = [];
  for (const [, block] of texts.flatMap(text => [...text.matchAll(BLOCK)])) {
    const opening = block!.split("\n\n", 1)[0]!, now = cut(block!.slice(opening.length));
    const gone = [...(opening.split("No longer in force: ")[1] ?? "").matchAll(/"([^"]*)"/g)].map(match => match[1]!);
    const replaced = new Set([...gone, ...now.map(nameOf)]);
    parts = [...(opening.startsWith(WHOLE) ? [] : parts.filter(part => !replaced.has(nameOf(part)))), ...now];
  }
  return [typeof system === "string" ? system : (system ?? []).map(block => block.text).join("\n"), ...parts].join("\n\n");
}

/** The messages as they were said: without what the host put beside them. */
export function saidIn(messages: readonly Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const bare = (text: string) => text.replace(BLOCK, "");
  return messages.map(one => ({ ...one, content: typeof one.content === "string" ? bare(one.content)
    : (one.content as Anthropic.ContentBlockParam[]).map(block => (block.type === "text" ? { ...block, text: bare(block.text) } : block)) }) as Anthropic.MessageParam);
}
