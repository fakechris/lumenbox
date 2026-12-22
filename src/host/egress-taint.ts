/**
 * Later calls after a recorded sensitive read (INV-1309, INV-3312). The policy gate
 * decides consent, including full access. The relay enforces network restrictions.
 * A vault source records credential resolution on a host or browser path. An authorized
 * sandbox command receiving its secret leaves existing sources unchanged. This check
 * cannot constrain the program that received the value. See docs/04 §15.
 *
 * Deliberately narrow:
 *   - **Only outside the allow list.** A tainted turn posting to the API the box exists to talk
 *     to is the job; asking there would teach people to click through.
 *   - **No whitelist means nothing is whitelisted.** The relay reads an empty list as "any host"
 *     because it has nothing to compare against; this rule reads it as "no host was named", which
 *     is the safe reading when the question is whether a secret may leave.
 *   - **Unknown is outside.** A command string cannot prove the destinations of the
 *     process it starts. Only a host-enforced offline launch exempts that process.
 */
import { MCP_SEPARATOR } from "./mcp.ts";
import { officeConnector } from "./office-write.ts";
import { sideEffectOf } from "./side-effects.ts";
import { permitted } from "../egress/relay.ts";
import { isLoopbackHost } from "../egress/loopback.ts";

/**
 * What a turn read that makes its outbound calls a question. `vault`: a secret, so leaving the
 * allow list asks (INV-1309). `outside`: content from outside the box (a page, a search, a
 * connector's or an MCP server's result), so the first call to a service this turn has not used
 * yet asks (INV-1366) — even a read sends its arguments, which the outside text may have chosen.
 */
export type TaintSource = "vault" | "outside" | "unknown";

const SOURCE_TEXT: Record<TaintSource, string> = {
  unknown: "material from a turn without a sensitivity checkpoint",
  vault: "a vault secret",
  outside: "content from outside the box",
};

/** What the gate learned about a call: why the turn is tainted and where the call would go. */
export interface Taint {
  sources: TaintSource[];
  /** Where the call would reach, in the words the card and the record use. */
  target: string;
  /** Which rule asked: leaving the allow list (default) or a service's first use this turn. */
  rule?: "egress" | "first-use";
}

/** Where a call would reach: hosts the host could read off the input, or a target it could not. */
export type Outbound = { hosts: string[] } | { unknown: string };

/** Sources follow the open turn. Service first-use exemptions expire at restart. */
export class TurnTaint {
  private readonly turns = new Map<string, Set<TaintSource>>();
  /** The services (MCP servers, connectors) each turn has already called, for the first-use rule. */
  private readonly used = new Map<string, Set<string>>();

  private readonly ledgers = new Map<string, Pick<import("./resume.ts").StepLedger, "markSource">>();

  track(id: string, steps?: Pick<import("./resume.ts").StepLedger,"markSource" | "sourcesOf" | "beginTracking">, resume?: string): void {
    if (steps) this.ledgers.set(id, steps);
    if (!resume) steps?.beginTracking(id);
    if (resume) {
      const sources = steps?.sourcesOf(resume) ?? ["unknown" as const];
      if (resume === id) this.turns.set(id, new Set(sources));
      else {
        for (const source of sources) this.mark(id, source);
        steps?.beginTracking(id);
      }
    }
  }

  /**
   * The turn an approval's answer opens keeps what the asking turn read (INV-3435): from that turn while it is open, else
   * from its record, and "unknown" when neither can say. Only that one turn: a later message starts as any turn does.
   */
  inherit(id: string, from: string, steps?: Pick<import("./resume.ts").StepLedger, "sourcesOf">): void {
    if (from === id) return;
    const open = this.turns.get(from);
    for (const source of open ?? steps?.sourcesOf(from) ?? ["unknown" as const]) this.mark(id, source);
  }

  close(id: string): void {
    this.turns.delete(id);
    this.used.delete(id);
    this.ledgers.delete(id);
  }

  /** Records that this turn called the service; a later call to it is not a first use. */
  markUsed(turnId: string, service: string): void {
    if (turnId === "") return;
    const set = this.used.get(turnId) ?? new Set<string>();
    set.add(service);
    this.used.set(turnId, set);
  }

  hasUsed(turnId: string | undefined, service: string): boolean {
    return turnId !== undefined && (this.used.get(turnId)?.has(service) ?? false);
  }

  mark(turnId: string, source: TaintSource): void {
    if (turnId === "") return;
    const set = this.turns.get(turnId) ?? new Set<TaintSource>();
    if (set.has(source)) return;
    this.ledgers.get(turnId)?.markSource(turnId, source);
    set.add(source);
    this.turns.set(turnId, set);
  }

  sourcesOf(turnId: string | undefined): TaintSource[] {
    if (turnId === undefined) return [];
    return [...(this.turns.get(turnId) ?? [])];
  }
}

const OPAQUE = "an execution with unverified network destinations";

/** Where a call would reach, or undefined when it does not leave the box. */
export function outboundOf(tool: string, input: Record<string, unknown>): Outbound | undefined {
  const urlHost = (value: unknown): Outbound | undefined => {
    if (typeof value !== "string" || value.trim() === "") return undefined;
    try {
      const host = new URL(value.trim()).hostname.toLowerCase();
      return isLoopbackHost(host) ? undefined : { hosts: [host] };
    } catch {
      return { unknown: "an address the host could not read" };
    }
  };
  switch (tool) {
    case "WebFetch":
    case "browser_open":
      return urlHost(input.url);
    case "WebSearch":
      return { unknown: "the web search provider" };
    case "bash":
    case "RunOnHost":
    case "local_run":
      return { unknown: OPAQUE };
    case "Delegate":
      return { unknown: "a delegated engine, which has a network of its own" };
    case "browser_upload":
      return { unknown: "the web page currently open" };
    case "FeishuWrite":
      if (input.action === "bitable_search") return {unknown: "a connected service"};
      break;
    case "connector_request":
    case "PoppyRequest":
      return { unknown: "a connected service" };
    default:
      break;
  }
  if (tool.includes(MCP_SEPARATOR)) return { unknown: `${tool.slice(0, tool.indexOf(MCP_SEPARATOR))}, a service outside the box` };
  const effect = sideEffectOf(tool, input);
  if (effect.tier === "reach") return { unknown: effect.action ?? "somewhere outside the box" };
  return undefined;
}

/** Whether every host is on the allow list. An empty list names nobody. */
export function allHostsAllowed(hosts: readonly string[], allow: readonly string[], port = 443): boolean {
  if (allow.length === 0) return false;
  return hosts.every(host => permitted({ host, port }, allow));
}

/**
 * The taint on one call, or undefined when there is nothing to ask about: the turn read
 * nothing private, the call stays in the box, or it goes only where the allow list says.
 */
export function taintOf(
  call: { tool: string; input: Record<string, unknown>; turnId?: string; shellOffline?: true },
  taint: TurnTaint,
  allow: readonly string[]
): Taint | undefined {
  const sources = taint.sourcesOf(call.turnId);
  if (sources.length === 0) return undefined;
  // The egress rule is the vault's: a turn that only read a web page must still be able to browse.
  if (sources.includes("vault") || sources.includes("unknown")) {
    const outbound = call.shellOffline && call.tool === "bash" ? undefined : outboundOf(call.tool, call.input);
    if (outbound !== undefined) {
      if (!("hosts" in outbound)) return { sources, target: outbound.unknown };
      if (!allHostsAllowed(outbound.hosts, allow)) return { sources, target: outbound.hosts.join(", ") };
    }
  }
  if (sources.includes("outside") || sources.includes("unknown")) {
    const service = serviceOf(call.tool, call.input);
    if (service !== undefined && !taint.hasUsed(call.turnId, service.key)) {
      return { sources: ["outside"], target: service.label, rule: "first-use" };
    }
  }
  return undefined;
}

/**
 * The outside service a call talks to, keyed for the first-use rule: an MCP server by name, a
 * connector by its id. Built-in tools that stay in the box, or reach the web through the relay's
 * own rules, are not services here.
 */
export function serviceOf(tool: string, input: Record<string, unknown>): { key: string; label: string } | undefined {
  if (tool.includes(MCP_SEPARATOR)) {
    const server = tool.slice(0, tool.indexOf(MCP_SEPARATOR));
    return { key: `mcp:${server}`, label: `the ${server} MCP server` };
  }
  const connector = tool === "connector_request" ? String(input.connector ?? "").trim().toLowerCase() : officeConnector(tool);
  return connector ? { key: `connector:${connector}`, label: `the ${connector} connector` } : undefined;
}

/** The card's and the record's words for a taint: the kind of thing read, never its content. */
export function describeTaint(taint: Taint): string {
  const read = taint.sources.map(source => SOURCE_TEXT[source]).join(" and ");
  if (taint.target === OPAQUE) return `[tainted: this turn read ${read}. Network destinations cannot be verified]`;
  if (taint.rule === "first-use") return `[tainted: this turn read ${read}; this is its first call to ${taint.target}]`;
  return `[tainted: this turn read ${read}; ${taint.target} is outside the box's egress allow list]`;
}

/**
 * After a call is allowed (INV-1366): it is a use of its service, and a call that reads outside
 * content taints the turn from here on. Marked after the call's own check, so the read itself is
 * not asked about; the next first use of another service is.
 */
export function noteAllowedCall(
  taint: TurnTaint,
  call: { tool: string; input: Record<string, unknown>; turnId?: string },
  externalTool: ((tool: string) => boolean) | undefined
): void {
  if (call.turnId === undefined) return;
  const service = serviceOf(call.tool, call.input);
  if (service !== undefined) taint.markUsed(call.turnId, service.key);
  if (externalTool?.(call.tool) === true) taint.mark(call.turnId, "outside");
}
