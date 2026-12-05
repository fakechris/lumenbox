/**
 * What an agent asked the person for on one card (AskSecret, INV-2214, INV-2496): secrets and settings, answered on the
 * page or from a phone.
 *
 * Each item waits on its own, by name, so a client that knows one item at a time (the classic page, the client API's
 * inbox) answers it as before; the page answers a whole card at once. A secret's value goes straight into the vault,
 * granted to the agent that asked — for commands on this computer, and for its sandbox only when the person chose that —
 * and nowhere else: not the transcript, not a log, not an answer the API keeps for a retry (the client API's `secret`
 * operations replay from memory, frame.ts). A setting (`kind: "value"`) is not a secret: it is said to the agent in
 * words. The agent is told, in one message per answer, what was saved where, what it now knows, and what was skipped —
 * and, when the person chose a scope nothing it has can use, that plainly, so it does not then ask for the value in the
 * chat or a terminal. Who answered is recorded, never what.
 */

import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { SecretAsk } from "../host/ask-secret-tool.ts";
import type { Grant, SecretUse, Vault } from "../host/vault.ts";

/** One waiting item, keyed by its name in `pending`. `group` is the card it was asked on. */
export interface SecretRequest extends Partial<Omit<SecretAsk, "id" | "description">> {
  agentId: string;
  agentName: string;
  id: string;
  description: string;
  group?: string;
  work?: WorkStamp;
  conversation?: string;
  at: string;
}

export interface SecretAnswerDeps {
  pending: Map<string, SecretRequest>;
  /** `list`, when given, keeps the grants other holders already have on a secret saved again. */
  vault: Pick<Vault, "setSecret"> & Partial<Pick<Vault, "list">>;
  deliverSystem(agentId: string, text: string, conversation: string, work?: WorkStamp): void;
  log(line: string): void;
}

/** One item answered: a value, and for a secret where it may be used (absent: this computer only). */
export interface SecretRequestReference {
  id: string;
  group?: string;
}

export interface SecretAnswer extends SecretRequestReference {
  value: string;
  scope?: SecretUse;
}

/** A setting's value as the agent is told it: one line, bounded. */
const said = (value: string): string => value.replace(/\s+/g, " ").trim().slice(0, 2000);

/** The grants a secret keeps when one agent's is set: everyone else's as they were, this agent's as the person chose. */
function grantsWith(vault: Partial<Pick<Vault, "list">>, id: string, agentId: string, scope: SecretUse): Grant[] {
  const holder = `agent:${agentId}`;
  const others = (vault.list?.().find(secret => secret.id === id)?.grants ?? []).filter(grant => grant.holder !== holder);
  return [...others, { holder, ...(scope === "sandbox" ? { sandbox: true as const } : {}) }];
}

/** What a secret's scope means for the agent, in the words it reads. */
function savedLine(request: SecretRequest, scope: SecretUse): string {
  if (scope === "sandbox") return `${request.id}: saved for your sandbox commands too — name it in bash \`secrets\` (or \`secret_stdin\` for a --…-stdin flag).`;
  if (request.usable?.host === false) {
    return `${request.id}: saved for commands on this computer only, and you have no such command, so you cannot use it. ` +
      "Do not ask for it in the chat or a terminal; say so in one line — the person can allow your sandbox in Settings → Team → Secrets.";
  }
  return `${request.id}: saved for commands on this computer — name it in \`secrets\` of RunOnHost or local_run.`;
}

/**
 * Answers items of one agent's card at once: `answers` saved or said, `skipped` put off ("not now"), `note` the person's
 * words. `forAgent`: the agent the person was shown, so an item another agent has since asked for under the same name is
 * not theirs to answer. `unknown`: none of it was waiting; `empty`: an answer with no value.
 */
export function answerSecrets(
  deps: SecretAnswerDeps,
  input: { answers: readonly SecretAnswer[]; skipped?: readonly (string | SecretRequestReference)[]; note?: string },
  by: string,
  forAgent?: string
): { outcome: "saved" | "unknown" | "empty"; saved: { id: string; scope?: SecretUse }[] } {
  if (input.answers.some(answer => answer.value.trim() === "")) return { outcome: "empty", saved: [] };
  const skipped = (input.skipped ?? []).map(item => typeof item === "string" ? { id: item } : item);
  const references: SecretRequestReference[] = [...input.answers, ...skipped];
  const requests = references.map(reference => deps.pending.get(reference.id));
  if (references.some((reference, index) => reference.group !== undefined && requests[index]?.group !== reference.group)) return { outcome: "unknown", saved: [] };
  const agentId = forAgent ?? requests.find(request => request !== undefined)?.agentId;
  if (agentId === undefined || requests.some(request => request === undefined || request.agentId !== agentId)) return { outcome: "unknown", saved: [] };
  const lines: string[] = [];
  const saved: { id: string; scope?: SecretUse }[] = [];
  for (const answer of input.answers) {
    const request = deps.pending.get(answer.id)!;
    deps.pending.delete(answer.id);
    if (request.kind === "value") {
      lines.push(`${request.id} = ${said(answer.value)}`);
      saved.push({ id: request.id });
      deps.log(`setting ${request.id} given to ${request.agentName} by ${by}`);
      continue;
    }
    // No scope said (the classic page, the client API, a card from before INV-2496): this computer only, as those
    // cards promise. The agent's own `use` only preselects the choice on the card; it never widens a grant.
    const scope: SecretUse = answer.scope ?? "host";
    // Into the vault, and the grant is the agent's — `agent:<id>`, the form a grant is read by (vault.ts grantCovers).
    deps.vault.setSecret({ id: request.id, description: request.description, value: answer.value, grants: grantsWith(deps.vault, request.id, agentId, scope) });
    lines.push(savedLine(request, scope));
    saved.push({ id: request.id, scope });
    deps.log(`secret ${request.id} saved for ${request.agentName} (${scope === "sandbox" ? "this computer and its sandbox" : "this computer"}) by ${by}`);
  }
  const skippedIds = skipped.map(item => { const request = deps.pending.get(item.id)!; deps.pending.delete(item.id); return request.id; });
  if (skippedIds.length > 0) deps.log(`asks ${skippedIds.join(", ")} of ${requests[0]!.agentName} put off by ${by}`);
  const first = requests[0]!;
  const note = input.note !== undefined && input.note.trim() !== "" ? ` They said: ${input.note.trim().slice(0, 300)}` : "";
  const body = [
    "[The person answered your request.",
    ...lines,
    skippedIds.length > 0 ? `Not now: ${skippedIds.join(", ")}. Do without ${skippedIds.length === 1 ? "it" : "them"}, or say plainly what cannot be done.` : "",
    saved.some(item => item.scope !== undefined) ? "You never see a secret's value; confirm it by its effect, never by printing it." : "",
  ].filter(line => line !== "");
  deps.deliverSystem(agentId, `${body.join("\n")}${note}]`, first.conversation ?? MAIN_CONVERSATION, first.work);
  return { outcome: "saved", saved };
}

/** One item answered, the way the classic page and the client API answer: `answerSecrets` with one value. */
export function answerSecret(deps: SecretAnswerDeps, id: string, value: string, by: string, forAgent?: string, scope?: SecretUse): "saved" | "unknown" | "empty" {
  return answerSecrets(deps, { answers: [{ id, value, ...(scope !== undefined ? { scope } : {}) }] }, by, forAgent).outcome;
}

/** Dismisses the item `id` without saving anything ("not now"); false when it was not waiting. */
export function dismissSecret(deps: SecretAnswerDeps, id: string, by: string): boolean {
  const request = deps.pending.get(id);
  if (request === undefined) return false;
  return answerSecrets(deps, { answers: [], skipped: [id] }, by).outcome === "saved";
}

/** Takes back an agent's waiting items, the named ones or all; the ids that were waiting. */
export function withdrawSecrets(deps: Pick<SecretAnswerDeps, "pending" | "log">, agentId: string, ids: readonly string[] | "all"): string[] {
  const gone: string[] = [];
  for (const [id, request] of deps.pending) {
    if (request.agentId !== agentId || (ids !== "all" && !ids.includes(id))) continue;
    deps.pending.delete(id);
    gone.push(id);
  }
  if (gone.length > 0) deps.log(`asks ${gone.join(", ")} withdrawn by the agent ${agentId}`);
  return gone;
}
