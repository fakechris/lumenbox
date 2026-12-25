/**
 * One emoji per message, kept beside the transcript (reactions.ts, INV-111): `GET` and `POST /api/reactions`. Read by anyone
 * who can read the thread; set by anyone who may drive, because a viewer reads and changes nothing — and a reaction is a
 * change other people see.
 */

import { type AgentRegistry, MAIN_CONVERSATION } from "../agents/registry.ts";
import { type ApiError, apiError } from "./api-error.ts";
import { isReactionEmoji, type ReactionMap, readReactions, setReaction } from "./reactions.ts";

export interface ReactionDeps {
  registry: Pick<AgentRegistry, "has" | "contextStore">;
  readJson: () => Promise<Record<string, unknown>>;
  /** Refuses a caller who may not drive the agent, and answers them; true when it did. */
  refused: (agentId?: string) => boolean;
  by: string;
  broadcast: (event: { type: "reaction"; agentId: string; conversation: string; index: number; emoji: string | null; by: string }) => void;
}

/** Undefined for any other route; `status` 0 when the refusal was already sent. */
export async function reactionRoute(route: string, url: URL, deps: ReactionDeps): Promise<{ status: number; body: ReactionMap | ApiError } | undefined> {
  const { registry } = deps, unknown = (agent: string) => ({ status: 404, body: apiError("agent-unknown", { agent }) });
  const pathOf = (id: string, conversation: string) => registry.contextStore(id, conversation).path("reactions");
  const sent = { status: 0, body: {} };
  if (route === "GET /api/reactions") {
    const id = url.searchParams.get("agent") ?? "";
    if (!registry.has(id)) return unknown(id);
    return { status: 200, body: readReactions(pathOf(id, url.searchParams.get("conversation") ?? MAIN_CONVERSATION)) };
  }
  if (route !== "POST /api/reactions") return undefined;
  if (deps.refused()) return sent;
  const body = await deps.readJson(), id = String(body.agent ?? "");
  if (!registry.has(id)) return unknown(id);
  if (deps.refused(id)) return sent;
  const conversation = typeof body.conversation === "string" && body.conversation !== "" ? body.conversation : MAIN_CONVERSATION;
  const index = Number(body.index);
  if (!Number.isInteger(index) || index < 0) return { status: 400, body: apiError("message-index") };
  const emoji = body.emoji === null || body.emoji === "" ? null : body.emoji;
  if (emoji !== null && !isReactionEmoji(emoji)) return { status: 400, body: apiError("reaction-unknown") };
  const map = setReaction(pathOf(id, conversation), { index, emoji, by: deps.by });
  deps.broadcast({ type: "reaction", agentId: id, conversation, index, emoji, by: deps.by });
  return { status: 200, body: map };
}
