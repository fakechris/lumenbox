import type Anthropic from "@anthropic-ai/sdk";
import { ORG_SKILL_PREVIEW_GUIDE } from "./export-template-skill.ts";

export const packTemplateTool: Anthropic.Tool = {
  name: "PackTemplate",
  description:
    "Prepare a private preview of one skill for organisation review, or stage a whole-bot template. " +
    "For a skill pass description and skill_draft only:\n\n" + ORG_SKILL_PREVIEW_GUIDE + "\n\n" +
    "For a whole-bot template, follow the export-template skill if installed. Pass the description, memories (job or " +
    "convention facts only, in their original words minus anything private), the skills and " +
    "routines by slug (with a rewritten body only where a detail had to be generalised — the " +
    "host reads the live files and uses your body text for the part below the frontmatter, " +
    "nothing else), and the connector names the work needs. The host drops what it cannot " +
    "pack and names it; a credential or a memory about a person refuses the whole call — " +
    "take it out and call again. A whole-bot template is shared only when the person publishes from the " +
    "card. For a whole-bot template, call this after one short " +
    "line of what you are keeping and leaving out; do not paste a draft in chat.",
  input_schema: {
    type: "object",
    properties: {
      skill_draft: { type: "string", description: "Single skill draft slug in the current box, for private preview." },
      description: {
        type: "string",
        description:
          "One to three sentences describing the skill or whole-bot template and who it is for.",
      },
      name: { type: "string", description: "The template's name. Defaults to your own." },
      title: { type: "string", description: "A short role label. Defaults to your own." },
      memory: {
        type: "array",
        description:
          "Facts worth carrying: how the work is done, where things are read from, conventions. " +
          "Original wording except what you took out. Not episodes, not notes, nothing about a person.",
        items: {
          type: "object",
          properties: {
            text: { type: "string" },
            kind: { type: "string", enum: ["fact", "pitfall"] },
            at: { type: "string", description: "The original record's date, when you know it." },
          },
          required: ["text"],
        },
      },
      skills: {
        type: "array",
        description: "Skills to include, by folder slug. `body` replaces the markdown below the frontmatter and nothing else.",
        items: {
          type: "object",
          properties: {
            slug: { type: "string" },
            body: { type: "string", description: "Rewritten job text, only when something had to be generalised. Never the raw file." },
            description: { type: "string", description: "A rewritten one-line description, only when the file's has to change." },
          },
          required: ["slug"],
        },
      },
      routines: {
        type: "array",
        description:
          "Routines to include, by folder slug — the skills with a schedule or trigger. Chat keys, " +
          "agent names and the timezone become {placeholders} the importing person fills in; you " +
          "do not need to remove them yourself.",
        items: {
          type: "object",
          properties: {
            slug: { type: "string" },
            body: { type: "string" },
            description: { type: "string" },
          },
          required: ["slug"],
        },
      },
      connectors: {
        type: "array",
        description: "Connector names the kept skills and routines depend on: feishu, dingtalk, telegram, browser, mcp:<server>. Names only; nothing installs.",
        items: { type: "string" },
      },
      getting_started: {
        type: "string",
        description: "The slug of one included skill the new bot should read before it speaks, if there is one.",
      },
    },
    required: ["description"],
  },
};
