import { apiError } from "./api-error.ts";
import { randomUUID } from "node:crypto";
import { normaliseTags } from "../agents/team-names.ts";
import type { AgentRegistry } from "../agents/registry.ts";
import { recorded, type AdminAct, type WriteAdminAct } from "../host/admin-ledger.ts";
import { isMcpEntry } from "../host/scopes.ts";

// A transport connection can link requests. It does not identify a person using a shared credential.
const connections = new WeakMap<object, string>();
const settings = ["name", "description", "title", "model", "provider", "tools", "toolPermissions", "scopeId", "fallbackProviders", "tags"];

export function agentAudit(write: WriteAdminAct, refused: (event: AdminAct) => boolean, local: boolean,
  socket: object, registry: AgentRegistry, log: (message: string) => void) {
  let requestId: string | undefined;
  function eventFor(act: AdminAct, completed = false) {
    requestId ??= randomUUID();
    const connectionId = connections.get(socket) ?? randomUUID();
    connections.set(socket, connectionId);
    const event: AdminAct = { ...act, requestId, connectionId, phase: completed ? "completed" : "requested" };
    if (local) event.door = "local-owner";
    return event;
  }
  function change(act: AdminAct, completed = false) {
    const event = eventFor(act, completed);
    if (!completed) return refused(event);
    if (!recorded(write, event)) log("administration completion unavailable for " + requestId);
    return false;
  }
  return {
    change,
    creating(agentId: string, box: string) {
      if (change({ act: "agent.create", agentId, box })) throw Error("agent creation refused: audit unavailable");
    },
    created(agentId: string, box: string) { change({ act: "agent.create", agentId, box }, true); },
    update(agentId: string, body: Record<string, unknown>) {
      const tags = Array.isArray(body.tags) ? normaliseTags(body.tags) : undefined;
      const before = tags ? (registry.get(agentId).profile.tags ?? []).join(", ") : "";
      const after = tags?.join(", ");
      return { act: "agent.update", agentId, box: registry.boxOf(agentId).id,
        ...(after !== undefined && before !== after ? { before, after } : {}),
        operation: settings.filter(key => Object.hasOwn(body, key)).join(",") };
    },
    renameTeam(body: Record<string, unknown>, adminAct: WriteAdminAct) {
      let team = "", acts: AdminAct[] = [];
      const result = registry.renameTeam(String(body.from ?? ""), String(body.to ?? ""), (edits, target) => {
        team = target;
        acts = edits.map(edit => this.update(edit.id, { tags: edit.tags }));
        return recorded(adminAct, ...acts.map(act => eventFor(act)));
      });
      if ("refused" in result) return { status: result.code === "admin-ledger-failed" ? 503 : 400, body: apiError(result.code, result.vars) };
      for (const act of acts) change(act, true);
      return { status: 200, body: { ...result, team } };
    },
    upload(agentId?: string, fileId?: string, complete?: boolean) {
      return change({ act: "file.upload", ...(agentId ? { agentId, box: registry.boxOf(agentId).id } : { box: registry.box.id }),
        ...(fileId ? { fileId } : {}) }, complete);
    },
  };
}

/**
 * The tool list from a request body: an array of known names, `null` for "all",
 * `undefined` for "not provided", or an Error naming what was wrong.
 */
export function readToolList(value: unknown, known: readonly string[]): readonly string[] | null | undefined | Error {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) {
    return new Error("tools must be an array of tool names");
  }
  const unknown = (value as string[]).filter(name => !known.includes(name) && !isMcpEntry(name));
  if (unknown.length > 0) {
    return new Error(`Unknown tools: ${unknown.join(", ")}. Known: ${known.join(", ")}.`);
  }
  return value as string[];
}
