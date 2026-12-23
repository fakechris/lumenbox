import type { ForkEvents } from "./fork-events.ts";
import { FENCE_WORDS } from "./tool-capabilities.ts";

/**
 * What the host recorded this fork being refused, for the turn that reads its result (INV-3472): which tools and by which limit.
 * From the fence record, not from the child's account of it — a child that misreads one refusal as "nothing works" is not
 * the parent's only source. Empty when nothing was refused. Diagnosis only: it lends the parent nothing.
 */
export function fenceLine(context: { pendingWork?: { forks?: Pick<ForkEvents, "fences"> } | undefined }, forkId: string | undefined): string {
  const fences = forkId === undefined ? [] : context.pendingWork?.forks?.fences(forkId) ?? [];
  if (fences.length === 0) return "";
  const words = (fence: string | undefined) => (fence !== undefined && Object.hasOwn(FENCE_WORDS, fence) ? FENCE_WORDS[fence as keyof typeof FENCE_WORDS] : "limit not recorded");
  return `\n[host record: this fork was refused ${fences.map(({ tool, fence }) => `${tool} (${words(fence)})`).join(", ")}. Each refusal applied only to that call; none revoked access to another tool.]`;
}
