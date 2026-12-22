/**
 * Where an agent's AskSecret lands on this server, and how the page answers it (moved out of server.ts, INV-2496).
 *
 * - The ask: each item waits under its own id (secret-requests.ts), the page and the classic page are told one event per
 *   item, and the chat the agent was driven from is told what is asked and where to fill it in — as words, with no field
 *   and no button, because a secret is never collected in a chat (a card whose reply could carry a value would invite
 *   one). A setting is pointed to the same place: one card, one place to answer it.
 * - The answer: `POST /api/secrets/requests/answer` takes one item (`{id, value, group}`) or a card (`{answers:
 *   [{id, value, group, scope}], skip: [{id, group}], note}`). A group-less body remains valid for legacy requests without a
 *   group. Each saved secret is an administration act, named with where it may be used — never with its value.
 */

import { type A2uiMessage, SHOW_UI_CATALOG_ID } from "../host/show-ui-catalog.ts";
import type { AskSecretCall } from "../host/ask-secret-tool.ts";
import type { SecretUse } from "../host/vault.ts";
import { type SecretAnswer, type SecretAnswerDeps, type SecretRequest, type SecretRequestReference, type SecretWaits, alternateName, answerSecrets, dismissSecret, findSecret, secretTarget, withdrawSecrets } from "./secret-requests.ts";
import { secretRefOf } from "../host/attention.ts";
import { apiError } from "./api-error.ts";

/**
 * One item was asked for. `id` is its name; `waitId` and `conversation` say which wait, and where it was asked (INV-2849).
 * `kind` as the agent asked it: a `value` is a setting, said to the agent in words, never put in the vault (INV-2601).
 */
export interface SecretRequestedEvent {
  type: "secret_requested"; agentId: string; agentName: string; id: string; group: string; description: string; waitId: string; conversation?: string;
  kind?: "secret" | "value"; example?: string;
}

export interface SecretAskerDeps {
  pending: SecretWaits;
  broadcast(event: SecretRequestedEvent): void;
  /** The chat door that drove the agent, when there is one; undefined when nobody is there. */
  toChat?(input: { agentId: string; agentName: string; conversation?: string; principalId?: string; surfaceId: string; title: string; messages: A2uiMessage[] }): string | undefined;
  publicUrl(): string | undefined;
  log(line: string): void;
}

/** The chat's copy of the card: what is asked, how to get it, and that it is filled in in the app — nothing to answer with. */
export function chatNotice(agentName: string, items: readonly SecretRequest[], publicUrl: string | undefined): { title: string; messages: A2uiMessage[] } {
  const lines: string[] = [];
  for (const item of items) {
    lines.push(`${item.id} — ${item.description}${item.kind === "value" ? "" : "（密钥 · secret）"}`);
    for (const [index, step] of (item.steps ?? []).entries()) lines.push(`  ${index + 1}. ${step}`);
    if (item.link !== undefined) lines.push(`  ${item.link}`);
  }
  const where = publicUrl !== undefined && publicUrl !== "" ? ` ${publicUrl}` : "";
  lines.push(
    `请在 LumenBox 应用里填写（“需要你”）${where}。密钥不要发在聊天里，这里也不会收。`,
    `Fill this in in the LumenBox app (Needs you)${where}. Never send a secret in this chat; it is not collected here.`,
  );
  const components = [
    { id: "root", component: "Column", children: lines.map((_, index) => `l${index}`) },
    ...lines.map((line, index) => ({ id: `l${index}`, component: "Text", text: line })),
  ];
  return {
    title: `${agentName} 需要 / needs: ${items.map(item => item.id).join(", ")}`,
    messages: [
      { version: "v0.9", createSurface: { surfaceId: "ask", catalogId: SHOW_UI_CATALOG_ID } },
      { version: "v0.9", updateComponents: { surfaceId: "ask", components } },
    ],
  };
}

/** The host's side of AskSecret: shows a card, or takes back what is waiting. */
export function secretAsker(deps: SecretAskerDeps): (input: AskSecretCall) => string | undefined {
  return input => {
    if ("withdraw" in input) {
      // No event: `secret_requested` draws a card on the classic page. Both pages read the list every few seconds, and a
      // withdrawn item is gone from it, so its field goes with the next read.
      return withdrawSecrets(deps, input.agentId, input.withdraw).join(",");
    }
    const at = new Date().toISOString();
    const rows: SecretRequest[] = input.items.map(item => ({
      ...item, waitId: deps.pending.newId("sr"), agentId: input.agentId, agentName: input.agentName, group: input.group, at,
      ...(input.work !== undefined ? { work: input.work } : {}),
      ...(input.principalId !== undefined ? { principalId: input.principalId } : {}), ...(input.personId !== undefined ? { personId: input.personId } : {}),
      ...(input.conversation !== undefined ? { conversation: input.conversation } : {}),
    }));
    for (const row of rows) {
      // The same agent asking for the same name again takes its earlier ask back; another agent's ask for that name is untouched.
      deps.pending.withdraw(waiting => waiting.agentId === row.agentId && waiting.id === row.id && waiting.principalId === row.principalId,
        "asker-withdrew", `agent:${row.agentId}`, "asked again");
      // Listed by its name unless another agent's request already is: that one keeps the name, this one goes by its own id.
      deps.pending.ask({ ...row, listedAs: deps.pending.list().some(waiting => secretRefOf(waiting) === row.id) ? row.waitId : row.id });
      deps.broadcast({ type: "secret_requested", agentId: row.agentId, agentName: row.agentName, id: row.id, group: input.group, description: row.description, waitId: row.waitId,
        ...(row.kind !== undefined ? { kind: row.kind } : {}), ...(row.example !== undefined ? { example: row.example } : {}),
        ...(row.conversation !== undefined ? { conversation: row.conversation } : {}) });
    }
    const notice = chatNotice(input.agentName, rows, deps.publicUrl());
    const chat = deps.toChat?.({ agentId: input.agentId, agentName: input.agentName, ...(input.conversation !== undefined ? { conversation: input.conversation } : {}),
      ...(input.principalId !== undefined ? { principalId: input.principalId } : {}), surfaceId: `ask-${input.group}`, ...notice });
    if (chat !== undefined) deps.log(`asks ${rows.map(row => row.id).join(", ")} of ${input.agentName} pointed to the app in ${chat}`);
    return chat !== undefined ? "in the app, and the chat was told where" : "in the app";
  };
}

export interface SecretRouteContext {
  route: string;
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  refusedAdmin(): boolean;
  mayReadAgent(agentId: string): boolean;
  mayAnswer?: ((wait: SecretRequest) => boolean) | undefined;
  /** Records an administration act first; true when it could not be, and the request was answered. */
  actRefused(...acts: { act: string; subject: string; after?: string }[]): boolean;
  by: string;
  notPending(id: string): unknown;
  valueRequired(): unknown;
  /** Called for each answered secret so conversational Custom connectors auto-register (INV-2777). */
  onSecretSaved?(saved: { secretId: string; description?: string; agentId?: string }): void;
}

const scopeOf = (raw: unknown): SecretUse | undefined => (raw === "sandbox" || raw === "host" ? raw : undefined);

/** The name is waiting, but not on the card the person answered: it was asked again since their page drew it. */
function changedSince(waits: Pick<SecretWaits, "list">, reference: SecretRequestReference): boolean {
  const found = findSecret(waits, reference.id, { group: reference.group });
  // A body that names no card answers only a request that has none (one from before cards carried a group).
  return found !== undefined ? found.group !== reference.group : waits.list().some(request => request.id === reference.id);
}

/** The routes; false when `route` is none of them. */
export async function secretRequestRoute(deps: SecretAnswerDeps, context: SecretRouteContext): Promise<boolean> {
  const { route } = context;
  if (route === "GET /api/secrets/requests") {
    context.send(200, { requests: deps.pending.list().filter(entry => context.mayAnswer?.(entry) ?? context.mayReadAgent(entry.agentId)) });
    return true;
  }
  if (route !== "POST /api/secrets/requests/answer" && route !== "POST /api/secrets/requests/dismiss") return false;
  if (context.refusedAdmin()) return true;
  const body = await context.body();
  const visible = { list: () => deps.pending.list().filter(entry => context.mayAnswer?.(entry) ?? true) };
  const waiting = (reference: SecretRequestReference) => {
    const request = findSecret(deps.pending, reference.id, { group: reference.group });
    return request && (context.mayAnswer?.(request) ?? true) ? request : undefined;
  };
  if (route === "POST /api/secrets/requests/dismiss") {
    const id = String(body.id ?? ""), group = typeof body.group === "string" ? body.group : undefined;
    if (changedSince(visible, { id, ...(group !== undefined ? { group } : {}) })) { context.send(409, { ...apiError("request-changed"), id }); return true; }
    if (context.mayAnswer && !waiting({ id, ...(group !== undefined ? { group } : {}) })) { context.send(404, context.notPending(id)); return true; }
    context.send(200, { dismissed: dismissSecret(deps, id, context.by, { group }) });
    return true;
  }
  const answerOf = (raw: Record<string, unknown> | undefined): SecretAnswer => {
    const scope = scopeOf(raw?.scope);
    const group = typeof raw?.group === "string" ? raw.group : undefined;
    const alias = raw?.saveAs;
    return { ...(alias === undefined ? {} : { saveAs: typeof alias === "string" ? alias : "" }),
      id: String(raw?.id ?? ""), value: typeof raw?.value === "string" ? raw.value : "", ...(group !== undefined ? { group } : {}), ...(scope !== undefined ? { scope } : {}) };
  };
  const answers: SecretAnswer[] = Array.isArray(body.answers) ? (body.answers as Record<string, unknown>[]).map(answerOf) : body.id !== undefined ? [answerOf(body)] : [];
  const skipped = Array.isArray(body.skip) ? body.skip.map(item => {
    const raw = typeof item === "object" && item !== null ? item as Record<string, unknown> : undefined;
    const group = typeof raw?.group === "string" ? raw.group : undefined;
    return { id: String(raw?.id ?? item ?? ""), ...(group !== undefined ? { group } : {}) };
  }) : [];
  const first = answers[0]?.id ?? skipped[0]?.id ?? "";
  if (answers.length === 0 && skipped.length === 0) { context.send(400, context.valueRequired()); return true; }
  if (answers.some(answer => answer.value === "")) { context.send(400, context.valueRequired()); return true; }
  const changed = [...answers, ...skipped].find(reference => changedSince(visible, reference));
  if (changed !== undefined) { context.send(409, { ...apiError("request-changed"), id: changed.id }); return true; }
  const missing = [...answers, ...skipped].find(reference => waiting(reference) === undefined);
  if (missing !== undefined) { context.send(404, context.notPending(missing.id)); return true; }
  const targets = new Set<string>();
  for (const answer of answers) {
    const row = waiting(answer)!, scope = answer.scope ?? "host";
    const target = answer.saveAs ?? answer.id;
    if (targets.has(target) || (answer.saveAs !== undefined && (!answer.group || row.kind === "value"))) {
      context.send(400, apiError("security-secret-denied"));
      return true;
    }
    targets.add(target);
    if (row.kind === "value" || secretTarget(deps, row, scope, answer.saveAs)) continue;
    const saveAs = alternateName(deps, row, scope);
    context.send(409, saveAs ? { ...apiError("secret-name-conflict"), id: row.id, saveAs } : apiError("security-secret-denied"));
    return true;
  }
  // Record the act first for every pending secret: refusal before a written line is safe, a store before one is not.
  const acts = answers
    .filter(answer => waiting(answer)?.kind !== "value")
    .map(answer => {
      const row = waiting(answer), where = answer.scope ?? "host";
      const target = secretTarget(deps, row!, where, answer.saveAs)!;
      const grant = target.grants.at(-1);
      return { act: "vault.answer", subject: target.id, ...(grant !== undefined ? { after: `${grant.holder} · ${where === "sandbox" ? "this computer and its sandbox" : "this computer"}` } : {}) };
    });
  if (acts.length > 0 && context.actRefused(...acts)) return true;
  const savedMeta = answers
    .map(answer => ({ answer, row: waiting(answer) }))
    .filter(pair => pair.row !== undefined && pair.row.kind !== "value");
  const answered = answerSecrets(deps, { answers, skipped, ...(typeof body.note === "string" ? { note: body.note } : {}) }, context.by);
  if (answered.outcome === "saved") {
    if (context.onSecretSaved) {
      for (const [index, pair] of savedMeta.entries()) {
        context.onSecretSaved({ secretId: acts[index]!.subject, description: pair.row?.description, agentId: pair.row?.agentId });
      }
    }
    context.send(200, { saved: true, items: answered.saved });
  }
  else if (answered.outcome === "unknown") context.send(404, context.notPending(first));
  else context.send(400, context.valueRequired());
  return true;
}
