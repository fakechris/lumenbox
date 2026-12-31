import type Anthropic from "@anthropic-ai/sdk";
import { AUDIT_READ_TOOLS } from "./audit-context.ts";
import { applyRoutineOutcomeRoster } from "./routine-outcome.ts";
import { applyRoutineOutboundRoster } from "./routine-outbound.ts";
import { catalogHint, GATEWAY_TOOLS, lookupPair, orderChatTools, ROSTER_BUDGET, splitRoster } from "./tool-roster.ts";
import { PERSON_FACING_TOOLS, PERSON_RESPONSE_TOOLS, SILENCE_TOOL, routineAllowsGatewayTool } from "./tools.ts";

interface TurnRoster {
  stable: boolean;
  tailRoster: boolean;
  personIsHere: boolean;
  personCanAnswer: boolean;
  canNotifyChat: boolean;
  silenceOffered: boolean;
  outcome: boolean;
  updates?: boolean;
  outbound: boolean;
  directMcp: Anthropic.Tool[];
  externalCount: number;
  discovering?: boolean;
  routineScope?: Set<string>;
  audit: boolean;
}

/** Start with only the current grant. A schema on the wire is never dispatch authority. */
export function turnRoster(granted: Anthropic.Tool[], turn: TurnRoster) {
  const { stable, tailRoster, personIsHere, personCanAnswer, canNotifyChat, silenceOffered,
    directMcp, externalCount, discovering } = turn;
  const active = ({ name }: Anthropic.Tool) =>
    (personIsHere || !PERSON_FACING_TOOLS.has(name) || (name === "Tell" && canNotifyChat)) &&
    (personCanAnswer || !PERSON_RESPONSE_TOOLS.has(name)) && (silenceOffered || name !== SILENCE_TOOL);

  // Split before applying interaction mode so crossing the roster budget cannot
  // switch the entire catalog between direct and deferred on the next message.
  let split = splitRoster(stable ? granted : granted.filter(active), !stable && silenceOffered);
  // The widest roster used to swap Tell for silence. If both don't fit,
  // keep Tell behind the existing gateway in both modes.
  if (stable && split.deferred.length && split.resident.length + GATEWAY_TOOLS.size > ROSTER_BUDGET)
    split = splitRoster(granted, true);
  const base = applyRoutineOutcomeRoster(split, turn.outcome, turn.updates);
  const roster = applyRoutineOutboundRoster(base, turn.outbound);
  const deferred = roster.deferred.filter(active);
  const scoped = [...roster.resident, ...directMcp, ...lookupPair(externalCount, roster.deferred, discovering, tailRoster)]
    .filter(tool => routineAllowsGatewayTool(tool.name, turn.routineScope, deferred))
    .filter(tool => !turn.audit || AUDIT_READ_TOOLS.has(tool.name));
  const schemas = tailRoster ? orderChatTools(scoped, directMcp, PERSON_FACING_TOOLS, SILENCE_TOOL) : scoped;
  const tools = stable ? schemas.filter(active) : schemas;
  const unavailable = stable ? schemas.filter(tool => !active(tool)).map(tool => tool.name) : [];
  const catalog = tailRoster && tools.some(t => t.name === "FindMcpTool") ? "FindMcpTool: " + catalogHint(externalCount, deferred, discovering).trim() : undefined;
  const mode = unavailable.length
    ? `## Current tool availability\nDo not call these tools on this turn, even via another tool: ${unavailable.join(", ")}.`
    : undefined;
  // Older callbacks used the gateway for Tell. Accept that spelling without listing it twice.
  const tell = stable && silenceOffered && granted.length > ROSTER_BUDGET && tools.find(t => t.name === "Tell");
  const gateway = tell ? [...deferred, tell] : deferred;
  return { tools, deferred, schemas, catalog, mode, gateway };
}
