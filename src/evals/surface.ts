/**
 * The prompt and the tool schema an agent is sent (INV-1862): what a change to `prompt.ts` or to a
 * tool's description actually changes.
 *
 * Read off the first request of a real turn rather than assembled here: the stack builds the
 * system prompt and the tool list from the agent's configuration, and a second assembly of them
 * would be a second definition that drifts. So one turn is run on the episode stack with a model
 * that answers one line, and what it was sent is the surface.
 *
 * This file imports the product (`../host/`) relatively. Loaded from a checkout it gives that
 * checkout's surface; loaded from the frozen tree of another commit (frozen.ts) it gives that
 * commit's. Nothing here knows which.
 */

import type Anthropic from "@anthropic-ai/sdk";
import { type ProviderProfile, resolveProvider } from "../host/provider.ts";
import { type EpisodeOptions, runEpisode } from "../host/scenario.ts";
import { fakeModel } from "../host/testing/fake-model.ts";
import { blankIds } from "./cache.ts";
import { canonical, digest } from "./corpus.ts";
import { say, starterSkillSet } from "./subjects.ts";

/**
 * Which agent, as an episode describes one. Everything is optional: the default is the agent the
 * evaluation's episodes run — one agent, the starter skills, the default provider's profile.
 */
export interface AgentConfiguration {
  /** The agents; the one whose request is read is the first by name, as the roster lists them. */
  team?: EpisodeOptions["team"];
  /** The skills the prompt lists. Default: the starter skills. */
  skills?: EpisodeOptions["skills"];
  /** A desktop index, when the browser tools are to be offered. */
  display?: number;
  provider?: ProviderProfile;
  /** A turn nobody is waiting on — a schedule's — instead of a person's: another tool list and the unattended conduct. */
  unattended?: boolean;
  /** Folders on this computer connected for the agent (INV-2394): what those tools add, which an agent without them never pays. */
  localFolders?: { path: string; mode: "ro" | "rw" }[];
}

export interface PromptSurface {
  /** The system prompt as sent, its blocks joined, with the run's own agent ids blanked. */
  system: string;
  /** The tool list as sent: name, description and input schema of each. */
  tools: Anthropic.ToolUnion[];
  /**
   * The prompt on either side of the cache breakpoint (prompt.ts): what holds for the life of a conversation, and what
   * the turn rewrites — here with no memory and no tasks, so its floor. The first is the system prompt; the second rides
   * the message (host-context.ts), and is read there, or off the second system block where it still stands in one.
   */
  parts: { stable: string; volatile: string };
  /** UTF-8 bytes of the system prompt, of its two parts, and of the tool list as JSON. */
  bytes: { system: number; stable: number; volatile: number; tools: number };
  /** One name for the pair: two configurations with the same digest send the same prompt and tools. */
  digest: string;
}

/** This computer with these folders connected for the front agent, online, its daemon never called: only what the turn is offered is read. */
function thisComputerWith(folders: readonly { path: string; mode: "ro" | "rw" }[]) {
  return (agentId: string) => ({
    state: () => ({ enabled: true, grants: folders.map((folder, index) => ({ id: `lg_${index}`, agentId, path: folder.path, mode: folder.mode, connectedBy: "the person", connectedAt: "2026-11-30T00:00:00.000Z" })) }),
    online: () => true,
    computerName: () => "the person's Mac",
    daemon: () => undefined,
    hosts: () => [],
  });
}

/** What the host put beside the first message, without its wrapping. */
function besideMessage(messages: readonly Anthropic.MessageParam[]): string {
  return /<host_context>\n[^\n]*\n\n([\s\S]*?)\n<\/host_context>/.exec(String(messages[0]?.content))?.[1] ?? "";
}

export async function promptSurface(configuration: AgentConfiguration = {}): Promise<PromptSurface> {
  let first: Anthropic.MessageCreateParams | undefined;
  const client = fakeModel(async ({ params }) => {
    // Kept at the moment of the call: the turn goes on appending to what it sent.
    first ??= structuredClone({ system: params.system, tools: params.tools, messages: params.messages }) as Anthropic.MessageCreateParams;
    return say("A deterministic stand-in answered; no model was asked.");
  }, { streamText: true });
  const starters = starterSkillSet(true);
  const result = await runEpisode({
    team: configuration.team ?? [{ name: "Nova" }],
    says: configuration.unattended === true ? [] : ["hello"],
    ...(configuration.unattended === true ? { drive: async ({ bus, frontId }) => {
      // Sent as the orchestrator sends a routine's run, so the turn is the one a schedule starts.
      bus.sendFromUser(frontId, "[scheduled] hello", { execution: {kind:"root",source:"scheduler",subject:frontId}, steerable: false, lane: "background", synthetic: true }); // model-text: routine
      await bus.runExclusive(frontId, { userDriven: true });
    } } satisfies Pick<EpisodeOptions, "drive"> : {}),
    skills: configuration.skills ?? starters.skills,
    files: starters.files,
    client,
    provider: configuration.provider ?? resolveProvider("anthropic"),
    ...(configuration.display !== undefined ? { display: configuration.display } : {}),
    ...(configuration.localFolders !== undefined ? { local: thisComputerWith(configuration.localFolders) } : {}),
  });
  result.cleanup();
  if (first === undefined) throw new Error("the turn made no model call, so there is no prompt to read");
  const blocks = (typeof first.system === "string" ? [first.system] : (first.system ?? []).map(block => block.text)).map(blankIds);
  const parts = { stable: blocks[0] ?? "", volatile: blankIds(besideMessage(first.messages)) || blocks.slice(1).join("\n\n") };
  const system = [parts.stable, parts.volatile].filter(Boolean).join("\n\n"), tools = first.tools ?? [];
  return {
    system,
    parts,
    tools,
    bytes: { system: Buffer.byteLength(system), stable: Buffer.byteLength(parts.stable), volatile: Buffer.byteLength(parts.volatile), tools: Buffer.byteLength(JSON.stringify(tools)) },
    digest: digest(canonical({ system, tools })).slice(0, 12),
  };
}
