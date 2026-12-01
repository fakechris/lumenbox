import type { AgentboxConfig } from "./config.ts";

export function readInvolute(value: unknown, warn: (message: string) => void): AgentboxConfig["involute"] {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    warn("config: involute must be an object of {url, agents}, ignoring it");
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  if (url === "") {
    warn("config: involute.url is required, ignoring the section");
    return undefined;
  }
  const agents: NonNullable<AgentboxConfig["involute"]>["agents"] = [];
  for (const entry of Array.isArray(raw.agents) ? raw.agents : []) {
    if (entry === null || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const agentId = typeof row.agentId === "string" ? row.agentId.trim() : "";
    const handle = typeof row.handle === "string" ? row.handle.trim().replace(/^@/, "") : "";
    const secretId = typeof row.secretId === "string" ? row.secretId.trim() : "";
    // All three or none: an entry missing its credential would fall back to whatever
    // token the process holds, which is the shared-identity failure this exists to end.
    if (agentId === "" || handle === "" || secretId === "") {
      warn(`config: involute.agents entry needs agentId, handle and secretId; ignoring ${agentId || handle || "it"}`);
      continue;
    }
    // Who answers when this one cannot (INV-556): `@handle` for another agent here, any
    // other text for a person to go and ask. Names who the thread is told to expect; the
    // hand-off itself is the ledger's, from `successorActorId` on the actor over there, so
    // the two should name the same one (INV-582).
    const successor = typeof row.successor === "string" && row.successor.trim() !== "" ? row.successor.trim() : undefined;
    agents.push({ agentId, handle, secretId, ...(successor !== undefined ? { successor } : {}) });
  }
  const askers = Array.isArray(raw.askers) ? raw.askers.filter((id): id is string => typeof id === "string" && id.trim() !== "") : undefined;
  const pollSeconds = typeof raw.pollSeconds === "number" && Number.isFinite(raw.pollSeconds) ? Math.max(15, Math.floor(raw.pollSeconds)) : undefined;
  const capacity = typeof raw.capacity === "number" && Number.isFinite(raw.capacity) ? Math.max(1, Math.floor(raw.capacity)) : undefined;
  return {
    url,
    agents,
    ...(askers !== undefined ? { askers } : {}),
    ...(pollSeconds !== undefined ? { pollSeconds } : {}),
    ...(capacity !== undefined ? { capacity } : {}),
  };
}
