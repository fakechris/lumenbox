import type Anthropic from "@anthropic-ai/sdk";
import type { AgentRegistry } from "../agents/registry.ts";
import type { BundleStore } from "./bundles.ts";
import type { OAuthGate } from "./oauth.ts";
import type { Vault } from "./vault.ts";
import { vaultPrincipal } from "./turn-principal.ts";

/** The OAuth connections this agent may call: provider ids, by grant, without an audit line. */
export function readCaller(context: Pick<import("./tools.ts").ToolContext, "agent" | "caller" | "registry" | "routineRunOf" | "conversation" | "workId">) {
  let boxId: string | undefined;
  try { boxId = context.registry.boxOf(context.agent.id).id; } catch { /* No box means no access. */ }
  return { agentId: context.agent.id, boxId, ...vaultPrincipal(context.caller), orgReader: context.caller?.orgReader,
    routine: () => {
      const run = context.conversation && context.workId ? context.routineRunOf?.(context.conversation) : undefined;
      return run?.state === "taken" && run.source?.runId === context.workId ? run.source : undefined;
    } };
}

export function connectorsFor(deps: { oauth?: OAuthGate; vault?: Vault; bundles?: BundleStore; caller?: Partial<import("./org-reads.ts").OrgCaller>;
  routineRunOf?: (conversation: string, workId?: string) => { id: string; state: string; source?: import("./routine-process.ts").RoutineOrigin } | undefined },
  agent: { id: string }, registry: AgentRegistry, conversation?: string, workId?: string): string[] {
  if (deps.oauth === undefined || deps.vault === undefined) return [];
  let box: { id: string; name: string } | undefined;
  try {
    const found = registry.boxOf(agent.id);
    box = { id: found.id, name: found.name };
  } catch {
    box = undefined;
  }
  const caller = { agentId: agent.id, ...vaultPrincipal(deps.caller) }; // whose grants count (INV-3375)
  const personal = deps.oauth
    .connected()
    .filter(connection => deps.vault!.covers(connection.id, { ...caller, scopeGrants: deps.bundles?.grantsSecret(box, connection.id) === true }))
    .map(connection => connection.provider);
  const shared = box && deps.oauth.orgReads?.offered({ ...caller, boxId: box.id, orgReader: deps.caller?.orgReader,
    routine: () => {
      const run = conversation && workId ? deps.routineRunOf?.(conversation, workId) : undefined;
      return run?.state === "taken" && run.id === workId && run.source?.runId === workId ? run.source : undefined;
    } });
  return personal.concat(shared || []);
}

export function connectorTool(connectors: readonly string[]): Anthropic.Tool {
    const managed = connectors.some(name => name.startsWith("orgc_"));
    return {
      name: "connector_request",
      description:
        (managed ? `Services: ${connectors.join(", ")}. For orgc_ IDs, omit the parenthesized label and use GET / with no headers or body. The host uses the organisation credential. ` :
          `Call a connected service's API as the person who authorized it: ${connectors.join(", ")}. `) +
        "Name the connector, the HTTP method and the API path (relative to the service's API base, " +
        "e.g. /user/repos for GitHub, /im/v1/messages for Feishu) and a JSON body when the call " +
        "takes one. The host attaches the credential and refreshes it when it lapses; you never " +
        "see it and must not ask for it. Reads are free; a write is reviewed like any outward act. " +
        "A key header alone does not guarantee deduplication. Check uncertain writes at the destination.",
      input_schema: {
        type: "object",
        properties: {
          connector: { type: "string", description: `One of: ${connectors.join(", ")}.` },
          method: { type: "string", description: "GET, POST, PUT, PATCH or DELETE. Default GET." },
          path: { type: "string", description: "The API path, starting with /. Query string allowed." },
          body: { description: "A JSON value sent as the request body, for methods that take one." },
          headers: {
            type: "object",
            description:
              "Extra request headers. Send `Idempotency-Key` on a POST that must not be done twice: " +
              "with it, a call whose answer is lost is sent again once; without it, a lost answer is " +
              "reported as unknown and left for you to check (INV-525).",
          },
        },
        required: ["connector", "path"],
      },
    };
}
