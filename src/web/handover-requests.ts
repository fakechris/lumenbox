export function handBackPending<T extends { id: string }>(
  pending: Map<string, T>,
  agentId: string,
  handoverId: unknown,
  deliver: (handover: T) => void
): "missing" | "changed" | "returned" {
  const current = pending.get(agentId);
  if (current === undefined) return "missing";
  if (typeof handoverId !== "string" || current.id !== handoverId) return "changed";
  pending.delete(agentId);
  deliver(current);
  return "returned";
}
