/**
 * AskSecret (moved from tools.ts, INV-2496 / INV-2103): one card for everything an agent needs from the person to set
 * something up — secrets (kept in the vault, never seen) and settings (a URL, an account name, returned in words).
 *
 * Each secret says where it will be used: `sandbox` (a command in the agent's sandbox, `bash` with `secrets`) or `host`
 * (a command on the person's computer). What the agent declared is only the card's preselection; the person chooses.
 * A secret nothing the agent has could use is not asked for — the agent is told why — so a person never fills a card in
 * for nothing and is never then asked to type the value into a terminal instead.
 *
 * The old call, `{ id, description }`, is one secret and still works; `withdraw: true` takes back what is still waiting.
 */

import { randomBytes } from "node:crypto";
import { offersLocal } from "./local-reach.ts";
import type { SecretUse } from "./vault.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";
import { vaultPrincipal } from "./turn-principal.ts";

/** One thing asked for, as the card and the answer read it. */
export interface SecretAsk {
  id: string;
  /** `value`: ordinary configuration, shown in clear and returned to the agent. */
  kind: "secret" | "value";
  description: string;
  steps?: string[];
  /** https only, shown with its whole host. */
  link?: string;
  example?: string;
  /** For a secret: where the agent said it will use it, the card's preselection. */
  use?: SecretUse;
  /** For a secret: what the agent has that could use it there, so the card can warn before saving. */
  usable?: { host: boolean; sandbox: boolean };
}

/** What the tool hands the host: a card to show, or a withdrawal of this agent's waiting asks (`all`, or by id). */
export type AskSecretCall =
  | { agentId: string; agentName: string; group: string; items: SecretAsk[]; conversation?: string; principalId?: string; work?: import("../agents/work-attention.ts").WorkStamp }
  | { agentId: string; withdraw: string[] | "all" };

export const MAX_ASKED = 8;

/** A name as an environment variable would be written, the way the old call normalised it. */
export const secretName = (raw: unknown): string => String(raw ?? "").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");

const text = (raw: unknown, max: number): string | undefined => {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value === "" ? undefined : value.slice(0, max);
};

/** An https address, or undefined: a link that hides where it goes is not a link a person should follow from a card. */
function httpsLink(raw: unknown): string | undefined | false {
  const value = text(raw, 500);
  if (value === undefined) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.toString() : false;
  } catch {
    return false;
  }
}

/** The items of a call, or what is wrong with it. */
export function parseAsks(input: Record<string, unknown>): SecretAsk[] | string {
  const raw = Array.isArray(input.items) ? input.items : input.id !== undefined ? [{ id: input.id, description: input.description }] : [];
  if (raw.length === 0) return "AskSecret needs `items` (or an id and a description).";
  if (raw.length > MAX_ASKED) return `At most ${MAX_ASKED} items on one card; ask for what this step needs.`;
  const asks: SecretAsk[] = [];
  for (const entry of raw as Record<string, unknown>[]) {
    const id = secretName(entry?.id);
    const description = text(entry?.description, 500);
    if (id === "" || description === undefined) return "Every item needs an id and a description.";
    if (asks.some(ask => ask.id === id)) return `${id} is on the card twice.`;
    const link = httpsLink(entry.link);
    if (link === false) return `${id}: a link must be a plain https address.`;
    const kind = entry.kind === "value" ? "value" : "secret";
    const steps = Array.isArray(entry.steps) ? entry.steps.map(step => text(step, 300)).filter((step): step is string => step !== undefined).slice(0, 8) : [];
    const example = kind === "value" ? text(entry.example, 200) : undefined;
    asks.push({
      id, kind, description,
      ...(steps.length > 0 ? { steps } : {}),
      ...(link !== undefined ? { link } : {}),
      ...(example !== undefined ? { example } : {}),
      ...(kind === "secret" && (entry.use === "sandbox" || entry.use === "host") ? { use: entry.use } : {}),
    });
  }
  return asks;
}

export async function askSecretTool(context: ToolContext, input: Record<string, unknown>): Promise<ToolOutcome> {
  if (input.withdraw === true) {
    if (context.askSecret === undefined) return { text: "Nothing to withdraw on this run.", isError: true };
    const items = Array.isArray(input.items) ? (input.items as Record<string, unknown>[]) : input.id !== undefined ? [{ id: input.id }] : [];
    const named = items.map(item => secretName(item?.id)).filter(id => id !== "");
    const gone = (context.askSecret({ agentId: context.agent.id, withdraw: named.length > 0 ? named : "all" }) ?? "").split(",").filter(id => id !== "");
    return { text: gone.length > 0 ? `Withdrew your request for ${gone.join(", ")}; the card no longer asks for it.` : "Nothing of yours was waiting." };
  }
  const parsed = parseAsks(input);
  if (typeof parsed === "string") return { text: parsed, isError: true };
  if (context.askSecret === undefined) {
    return { text: "There is nowhere to ask for a secret on this run. Say what you would need and stop.", isError: true };
  }
  // What this agent has that can use a secret: a command on the person's computer, a command in its sandbox.
  const host = context.hostRunner?.enabled === true || offersLocal(context.local, context.agent.id).length > 0;
  const sandbox = context.box !== undefined;
  const caller = { agentId: context.agent.id, ...vaultPrincipal(context.caller) }; // whose saved keys count (INV-3375)
  const notes: string[] = [];
  const asks: SecretAsk[] = [];
  for (const ask of parsed) {
    if (ask.kind === "value") { asks.push(ask); continue; }
    if (!host && !sandbox) { notes.push(`${ask.id}: not asked — you have no command, here or on their computer, that could use it.`); continue; }
    let use: SecretUse = ask.use ?? (host ? "host" : "sandbox");
    if (use === "host" && !host) { use = "sandbox"; notes.push(`${ask.id}: you have no command on their computer, so the card offers it to your sandbox.`); }
    if (use === "sandbox" && !sandbox) { use = "host"; notes.push(`${ask.id}: you have no sandbox, so the card offers it to commands on their computer.`); }
    const boxOfAgent = (() => { try { const box = context.registry.boxOf(context.agent.id); return { id: box.id, name: box.name }; } catch { return undefined; } })();
    const scopeGrants = use === "host" && context.bundles?.grantsSecret(boxOfAgent, ask.id) === true;
    const address = context.vault?.commandId?.(ask.id, caller.principalId, caller.identity) ?? ask.id;
    if (context.vault?.covers(address, { ...caller, scopeGrants }, new Date(), use) === true) {
      notes.push(`${ask.id}: already saved for you ${use === "sandbox" ? "in your sandbox" : "on their computer"}; not asked again. Name it in \`secrets\`.`);
      continue;
    }
    asks.push({ ...ask, use, usable: { host, sandbox } });
  }
  if (asks.length === 0) return { text: notes.join("\n") || "Nothing to ask." };
  const where = context.askSecret({
    agentId: context.agent.id, agentName: context.agent.profile.name,
    group: `ask-${randomBytes(6).toString("hex")}`, items: asks,
    ...(context.work ? { work: context.work } : {}),
    ...(context.conversation !== undefined ? { conversation: context.conversation } : {}),
    ...(context.caller?.userId !== undefined ? { principalId: context.caller.userId } : {}),
  });
  if (where === undefined) return { text: "The request could not be shown to anyone. Say what you would need and stop.", isError: true };
  const listed = asks.map(ask => (ask.kind === "value" ? `${ask.id} (a setting)` : `${ask.id} (a secret, for ${ask.use === "sandbox" ? "your sandbox" : "commands on their computer"} unless they choose otherwise)`));
  return {
    text: [
      `Asked the person on one card (${where}) for ${listed.join(", ")}. You never see a secret's value; a setting comes back to you in words. ` +
        "You will be told what they saved and what they skipped; until then continue with what does not need it, or end your turn saying what is waiting.",
      ...notes,
    ].join("\n"),
  };
}
