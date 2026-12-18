/**
 * What an agent asked the person for on one card (AskSecret, INV-2214, INV-2496): secrets and settings, answered on the
 * page or from a phone.
 *
 * Each item waits on its own, under an id made for it (`waitId`, host/person-waits.ts, INV-2849), and is still named to
 * a person by the secret's name and the card it was asked on (`id`, `group`), so a client that knows one item at a time
 * (the classic page, the client API's inbox) answers it as before; the page answers a whole card at once. Two agents
 * asking for the same name are two waits: each is answered, dismissed and told on its own. It used to be one slot per
 * name, and the second agent's ask erased the first's. The waits are on disk and are still answerable after a restart. A secret's value goes straight into the vault,
 * granted to the agent that asked — for commands on this computer, and for its sandbox only when the person chose that —
 * and nowhere else: not the transcript, not a log, not an answer the API keeps for a retry (the client API's `secret`
 * operations replay from memory, frame.ts). A setting (`kind: "value"`) is not a secret: it is said to the agent in
 * words. The agent is told, in one message per answer, what was saved where, what it now knows, and what was skipped —
 * and, when the person chose a scope nothing it has can use, that plainly, so it does not then ask for the value in the
 * chat or a terminal. Who answered is recorded, never what.
 */

import type { AgentBus } from "../agents/bus.ts";
import { MAIN_CONVERSATION } from "../agents/registry.ts";
import type { WorkStamp } from "../agents/work-attention.ts";
import type { SecretAsk } from "../host/ask-secret-tool.ts";
import type { PersonWait, PersonWaits } from "../host/person-waits.ts";
import { apiKeyId, commandName } from "../host/vault-names.ts";
import type { Grant, SecretUse, Vault } from "../host/vault.ts";

/** One waiting item. `id` is the secret's or setting's name, as the person reads it; `group` is the card it was asked on. */
export interface SecretRequest extends Partial<Omit<SecretAsk, "id" | "description">>, PersonWait {
  agentName: string;
  id: string;
  description: string;
  group?: string;
  /** What "Needs you" and the client API name the item by (host/attention.ts `secretRefOf`), fixed when it was asked. */
  listedAs?: string;
}

export type SecretWaits = PersonWaits<SecretRequest>;

/**
 * The waiting item a person means by a name: on that card when they say which (`group`), of that agent when they were
 * shown one (`agentId`). A bare name that two agents are waiting on names neither — an answer would be saved for an
 * agent the person was not shown — so it finds nothing.
 */
export function findSecret(waits: Pick<SecretWaits, "list">, name: string, where: { group?: string | undefined; agentId?: string | undefined } = {}): SecretRequest | undefined {
  const named = waits.list().filter(request => request.id === name && (where.group === undefined || request.group === where.group) && (where.agentId === undefined || request.agentId === where.agentId));
  return named.length === 1 ? named[0] : undefined;
}

export interface SecretAnswerDeps {
  pending: SecretWaits;
  /** `list`, when given, keeps the grants other holders already have on a secret saved again. */
  vault: Pick<Vault, "setSecret"> & Partial<Pick<Vault, "list">>;
  /** If present, an organisation grants to the owner, never to everyone who can drive a shared agent. */
  grantFor?(request: SecretRequest, scope: SecretUse): Grant | undefined;
  ownerOf?(request: SecretRequest): string | undefined;
  scoped?(): boolean;
  deliverSystem(agentId: string, text: string, conversation: string, work?: WorkStamp, principalId?: string): void;
  log(line: string): void;
}

export function secretAnswerDelivery(bus: Pick<AgentBus, "deliverSystem" | "workAttention">): SecretAnswerDeps["deliverSystem"] {
  return (id, text, room, work, person) => {
    if (work && bus.workAttention?.focusDisplaced(work, id, room)) {
      bus.deliverSystem(id, text, room, undefined, undefined, undefined, person, { noticeOf: work.id });
    } else {
      bus.deliverSystem(id, text, room, work, undefined, undefined, person);
    }
  };
}

/** One item answered: a value, and for a secret where it may be used (absent: this computer only). */
export interface SecretRequestReference {
  id: string;
  group?: string;
}

export interface SecretAnswer extends SecretRequestReference {
  saveAs?: string;
  value: string;
  scope?: SecretUse;
}

export type SecretAnswerOutcome = "saved" | "unknown" | "empty" | "conflict";

const exclusivelyHeld = (grants: Grant[], grant: Grant) => grants.length > 0 && grants.every(entry => entry.holder === grant.holder);

/** A second save confirms this exact free name. Never retarget a confirmation after another writer wins. */
export function alternateName(deps: SecretAnswerDeps, request: SecretRequest, scope: SecretUse): string | undefined {
  if (!deps.scoped?.() || request.kind === "value" || !request.group || !deps.vault.list) return undefined;
  const grant = deps.grantFor?.(request, scope);
  const address = grant && apiKeyId(deps.vault.list(), request.id, grant.holder);
  const existing = deps.vault.list().find(secret => secret.id === address);
  if (!grant || !existing || exclusivelyHeld(existing.grants, grant)) return undefined;
  const used = new Set([...deps.vault.list(), ...deps.pending.list()].map(row => commandName(row.id)));
  const stem = "MY_" + request.id.slice(0, 110);
  if (!/^MY_[A-Z0-9_]+$/.test(stem)) return undefined;
  let id = stem;
  for (let n = 2; used.has(id); n++) id = stem + "_" + n;
  return deps.grantFor?.({ ...request, id }, scope)?.holder === grant.holder ? id : undefined;
}

export function secretTarget(deps: SecretAnswerDeps, request: SecretRequest, scope: SecretUse, saveAs?: string): { id: string; grants: Grant[] } | undefined {
  if (saveAs !== undefined && saveAs !== alternateName(deps, request, scope)) return undefined;
  if (!deps.scoped?.()) return { id: request.id, grants: grantsWith(deps.vault, request.id, request.agentId, scope) };
  const grant = deps.grantFor?.(request, scope);
  if (!grant) return undefined;
  const entries = deps.vault.list?.() ?? [];
  const id = apiKeyId(entries, saveAs ?? request.id.trim(), grant.holder);
  if (!id) return undefined;
  const existing = entries.find(secret => secret.id === id);
  return !existing || exclusivelyHeld(existing.grants, grant) ? { id, grants: [grant] } : undefined;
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
): { outcome: SecretAnswerOutcome; saved: { id: string; scope?: SecretUse }[] } {
  if (input.answers.some(answer => answer.value.trim() === "")) return { outcome: "empty", saved: [] };
  const skipped = (input.skipped ?? []).map(item => typeof item === "string" ? { id: item } : item);
  const references: SecretRequestReference[] = [...input.answers, ...skipped];
  const found = references.map(reference => findSecret(deps.pending, reference.id, { group: reference.group, agentId: forAgent }));
  const agentId = forAgent ?? found.find(request => request !== undefined)?.agentId;
  if (agentId === undefined || found.some(request => request === undefined || request.agentId !== agentId)) return { outcome: "unknown", saved: [] };
  const requests = found as SecretRequest[];
  const targets = input.answers.map((answer, index) => {
    const request = requests[index]!;
    if (request.kind === "value") return answer.saveAs === undefined ? { id: request.id, grants: [] } : undefined;
    if (answer.saveAs !== undefined && answer.group !== request.group) return undefined;
    return secretTarget(deps, request, answer.scope ?? "host", answer.saveAs);
  });
  if (targets.some(target => target === undefined)) return { outcome: "conflict", saved: [] };
  const lines: string[] = [];
  const saved: { id: string; scope?: SecretUse }[] = [];
  for (const [index, answer] of input.answers.entries()) {
    const request = requests[index]!;
    if (request.kind === "value") {
      deps.pending.end(request.waitId, { how: "answered", by });
      lines.push(`${request.id} = ${said(answer.value)}`);
      saved.push({ id: request.id });
      deps.log(`setting ${request.id} given to ${request.agentName} by ${by}`);
      continue;
    }
    // No scope said (the classic page, the client API, a card from before INV-2496): this computer only, as those
    // cards promise. The agent's own `use` only preselects the choice on the card; it never widens a grant.
    const scope: SecretUse = answer.scope ?? "host";
    const id = answer.saveAs ?? request.id;
    deps.vault.setSecret({ ...targets[index]!, description: request.description, value: answer.value });
    // Ended once the value is in the vault: a save that throws leaves the request waiting, to be answered again.
    deps.pending.end(request.waitId, { how: "answered", by });
    if (answer.saveAs) lines.push(`For the requested ${request.id}, use ${id} instead. If needed map it to ${request.id} only inside the command. Never print the value.`);
    lines.push(savedLine({ ...request, id }, scope));
    saved.push({ id, scope });
    deps.log(`secret ${id} saved for ${request.agentName} (${scope === "sandbox" ? "this computer and its sandbox" : "this computer"}) by ${by}`);
  }
  // "Not now" is the person declining this ask: the agent does without.
  const skippedIds = requests.slice(input.answers.length).map(request => { deps.pending.end(request.waitId, { how: "refused", by, reason: "not now" }); return request.id; });
  if (skippedIds.length > 0) deps.log(`asks ${skippedIds.join(", ")} of ${requests[0]!.agentName} put off by ${by}`);
  const first = requests[0]!;
  const note = input.note !== undefined && input.note.trim() !== "" ? ` They said: ${input.note.trim().slice(0, 300)}` : "";
  const body = [
    "[The person answered your request.",
    ...lines,
    skippedIds.length > 0 ? `Not now: ${skippedIds.join(", ")}. Do without ${skippedIds.length === 1 ? "it" : "them"}, or say plainly what cannot be done.` : "",
    saved.some(item => item.scope !== undefined) ? "You never see a secret's value; confirm it by its effect, never by printing it." : "",
  ].filter(line => line !== "");
  deps.deliverSystem(agentId, `${body.join("\n")}${note}]`, first.conversation ?? MAIN_CONVERSATION, first.work, deps.ownerOf?.(first));
  return { outcome: "saved", saved };
}

/** One item answered, the way the classic page and the client API answer: `answerSecrets` with one value. */
export function answerSecret(deps: SecretAnswerDeps, id: string, value: string, by: string, forAgent?: string, scope?: SecretUse, group?: string): SecretAnswerOutcome {
  return answerSecrets(deps, { answers: [{ id, value, ...(scope !== undefined ? { scope } : {}), ...(group !== undefined ? { group } : {}) }] }, by, forAgent).outcome;
}

/** Dismisses the item `id` without saving anything ("not now"); false when it was not waiting. `where` says which, when a name alone does not. */
export function dismissSecret(deps: SecretAnswerDeps, id: string, by: string, where: { group?: string | undefined; agentId?: string | undefined } = {}): boolean {
  if (findSecret(deps.pending, id, where) === undefined) return false;
  return answerSecrets(deps, { answers: [], skipped: [{ id, ...(where.group !== undefined ? { group: where.group } : {}) }] }, by, where.agentId).outcome === "saved";
}

/** Takes back an agent's waiting items, the named ones or all; the names that were waiting. */
export function withdrawSecrets(deps: Pick<SecretAnswerDeps, "pending" | "log">, agentId: string, ids: readonly string[] | "all"): string[] {
  const gone = deps.pending.withdraw(request => request.agentId === agentId && (ids === "all" || ids.includes(request.id)), "asker-withdrew", `agent:${agentId}`).map(request => request.id);
  if (gone.length > 0) deps.log(`asks ${gone.join(", ")} withdrawn by the agent ${agentId}`);
  return gone;
}
