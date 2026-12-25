/**
 * What the page is told of the cards in a conversation it reads (docs/79 §6).
 *
 * The page keeps a card, and what the person typed on it, across reads: it needs to know which calls it has not
 * taken, not another whole card per call. So the last place a card is seen in the answer carries the calls that made
 * it what it is now, by their ids; the other places only say that the card was there. They are taken from the whole
 * record and not from the answer, which leaves out what is folded away or further back: a card moved while a
 * teammate's work was being read would otherwise show the older numbers.
 */
import type { SurfaceCall, SurfaceDraw } from "../host/show-ui-catalog.ts";
import type { DisplayEntry } from "./transcript.ts";

/** Enough for a page that was away for a while to go on from where it was; before that the card is given whole. */
export const SURFACE_CALLS_KEPT = 50;

export function withSurfaceCalls<T extends { kind: string }>(answer: readonly T[], record: readonly DisplayEntry[]): T[] {
  const last = new Map<string, number>(), drawn = (entry: { kind: string }) => entry.kind === "tools" ? (entry as Extract<DisplayEntry, { kind: "tools" }>).tools : [];
  answer.forEach((entry, index) => { for (const tool of drawn(entry)) if (tool.surface !== undefined) last.set(tool.surface.surfaceId, index); });
  if (last.size === 0) return [...answer];
  const made = new Map<string, { call: string; draw: SurfaceDraw }[]>();
  for (const entry of record) for (const { surface, toolUseId } of drawn(entry)) {
    if (surface === undefined || !last.has(surface.surfaceId)) continue;
    const calls = surface.moves === undefined && surface.close !== true ? [] : made.get(surface.surfaceId) ?? []; // it began here: what came before is another card
    calls.push({ call: toolUseId ?? `${(entry as { at?: string }).at ?? ""}#${calls.length}`, draw: surface }); // a record from before calls were named: its time and place name it
    made.set(surface.surfaceId, calls);
  }
  const callsOf = (surfaceId: string): SurfaceCall[] => {
    const calls = made.get(surfaceId) ?? [], sent = calls.slice(-SURFACE_CALLS_KEPT), began = calls[0]?.call;
    return sent.map(({ call, draw }, index) => index > 0 ? { call, messages: draw.moves ?? draw.messages }
      : { call, ...(began !== undefined && began !== call ? { began } : {}), messages: draw.messages });
  };
  return answer.map((entry, index) => {
    if (!drawn(entry).some(tool => tool.surface !== undefined)) return entry;
    const tools = drawn(entry), final = new Map(tools.flatMap((tool, at) => tool.surface !== undefined && last.get(tool.surface.surfaceId) === index ? [[tool.surface.surfaceId, at] as const] : []));
    return { ...entry, tools: tools.map((tool, at) => {
      if (tool.surface === undefined) return tool;
      const { moves: _moves, ...surface } = tool.surface;
      return { ...tool, surface: { ...surface, messages: [], ...(final.get(surface.surfaceId) === at ? { calls: callsOf(surface.surfaceId), ...titleOf(made.get(surface.surfaceId)) } : {}) } };
    }) };
  });
}

/** The card's title now: the last one a call gave it. */
function titleOf(calls: readonly { draw: SurfaceDraw }[] | undefined): { title?: string } {
  const title = calls?.at(-1)?.draw.title;
  return title !== undefined ? { title } : {};
}
