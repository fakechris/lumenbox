import type Anthropic from "@anthropic-ai/sdk";
import type { AgentRegistry } from "../agents/registry.ts";
import type { BundleStore } from "./bundles.ts";
import type { OAuthGate } from "./oauth.ts";
import type { Vault } from "./vault.ts";

/** The OAuth connections this agent may call: provider ids, by grant, without an audit line. */
export function connectorsFor(deps: { oauth?: OAuthGate; vault?: Vault; bundles?: BundleStore; caller?: { userId?: string } }, agent: { id: string }, registry: AgentRegistry): string[] {
  if (deps.oauth === undefined || deps.vault === undefined) return [];
  let box: { id: string; name: string } | undefined;
  try {
    const found = registry.boxOf(agent.id);
    box = { id: found.id, name: found.name };
  } catch {
    box = undefined;
  }
  const caller = {
    agentId: agent.id,
    ...(deps.caller?.userId !== undefined ? { principalId: deps.caller.userId } : {}),
  };
  const personal = deps.oauth
    .connected()
    .filter(connection => deps.vault!.covers(connection.id, { ...caller, scopeGrants: deps.bundles?.grantsSecret(box, connection.id) === true }))
    .map(connection => connection.provider);
  const shared = box && deps.oauth.orgReads?.offered({ agentId: agent.id, boxId: box.id });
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
        "see it and must not ask for it. Reads are free; a write is reviewed like any outward act.",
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
