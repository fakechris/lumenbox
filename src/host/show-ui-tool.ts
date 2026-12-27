import type { ToolContext, ToolOutcome } from "./tools.ts";
import { askedBy } from "./turn-principal.ts";

export async function showUi(input: Record<string, unknown>, context: ToolContext, workDir: string): Promise<ToolOutcome> {
  const surface = String(input.surface ?? "").trim();
  if (surface === "" || !/^[A-Za-z0-9_.-]{1,64}$/.test(surface)) {
    return { text: "Give the card a short `surface` id: letters, digits, `-`, `_`, `.`, up to 64.", isError: true };
  }
  if (context.showUI === undefined) {
    return { text: "There is nobody to show a card to on this run. Say it in words instead.", isError: true };
  }
  const shown = await context.showUI({
    ...askedBy(context.caller),
    agentId: context.agent.id,
    agentName: context.agent.profile.name,
    ...(context.conversation !== undefined ? { conversation: context.conversation } : {}),
    surface, ...(context.work ? { work: context.work } : {}), workDir, ...(context.toolUseId !== undefined ? { toolUseId: context.toolUseId } : {}),
    ...(input.components !== undefined ? { components: input.components } : {}),
    ...(input.data !== undefined ? { data: input.data } : {}),
    ...(input.patch !== undefined ? { patch: input.patch } : {}),
    ...(typeof input.title === "string" && input.title.trim() !== "" ? { title: input.title.trim() } : {}),
    ...(input.close === true ? { close: true } : {}),
  });
  if ("error" in shown) return { text: `Not shown: ${shown.error}`, isError: true };
  if (input.close === true) return { text: `Closed card ${surface}.` };
  return {
    text:
      `Shown ${shown.where} as card ${surface}. Their presses arrive as messages like ` +
      `[Action "<name>" on card ${surface}: {...}]. Say in one line what the card is for; ` +
      `continue, or stop if you are waiting on it.`,
  };
}
