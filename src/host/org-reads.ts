import { poppyRequest, poppyUrl } from "./poppy/http.ts";
import type { OrgConnectorRecord, OrgConnectorStore } from "./org-connectors.ts";
import type { ToolOutcome } from "./tool-outcome.ts";
import type { Vault } from "./vault.ts";

/** Stamped by authenticated web admission. A gateway tenant can have no local roster. */
export type MemberStamp = { member: string; gateway: boolean };
export type OrgCaller = { userId: string; orgReader?: MemberStamp };
interface Reader { orgReader?: MemberStamp; agentId: string; boxId?: string; principalId?: string; liveRoutine?: () => boolean }
export type ReadAuthority = (who: Reader) => boolean;

/** A fixed public HTTPS resource. The caller never supplies a destination or request headers. */
export function readEndpoint(raw: string | undefined): URL | undefined {
  if (!raw) return;
  try {
    const url = poppyUrl(raw);
    if (!url.search && !url.hash) return url;
  } catch { /* Invalid or private destination. */ }
  return;
}

export function readConfigured(record: OrgConnectorRecord): boolean {
  return record.enabled && record.mode === "managed_secret" && !!record.readerId && !!record.readRevision && !record.secretNeeded &&
    record.visibility.kind === "boxes" && record.visibility.boxIds.length === 1 &&
    !!record.managedSecretId?.startsWith("org_managed_") && !record.authHeader && !!readEndpoint(record.endpointUrl);
}

async function readResource(url: URL, token: string, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(15_000);
  const response = await poppyRequest(url.href, {
    headers: { authorization: "Bearer " + token }, signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Organisation read failed");
  }
  // The shared HTTPS transport bounds the incoming stream at 4 MiB before decoding.
  return response.text();
}

export class OrgReads {
  constructor(private readonly store: OrgConnectorStore, private readonly vault: Vault, private readonly get = readResource,
    private readonly authorized: ReadAuthority = who => who.principalId === undefined && who.liveRoutine?.() === true) {}

  allows(record: OrgConnectorRecord, who: Reader): boolean {
    return readConfigured(record) && record.readerId === who.agentId && record.visibility.kind === "boxes" &&
      record.visibility.boxIds[0] === who.boxId && this.vault.covers(record.managedSecretId!, { agentId: who.agentId, scopeGrants: true });
  }

  offered(who: Reader): string[] {
    if (!this.authorized(who)) return [];
    return this.store.listAll().filter(record => this.allows(record, who)).map(record => record.id + " (" + record.name + ")");
  }

  async read(id: string, who: Reader, input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutcome> {
    const refused: ToolOutcome = { outcome: "refused", isError: true, text: "Organisation read unavailable for this agent and sandbox. Ask the connection admin to check access." };
    const record = this.store.byId(id);
    if (!record || !this.authorized(who) || !this.allows(record, who)) return refused;
    if (input.path !== "/" || String(input.method ?? "GET").toUpperCase() !== "GET" || input.headers !== undefined || input.body !== undefined)
      return { outcome: "refused", isError: true, text: "This connection only reads its configured endpoint. Use GET / without headers or body." };
    signal?.throwIfAborted();
    const token = this.vault.resolve(record.managedSecretId!, { ...who, where: "host", scopeGrants: true, command: "GET " + id });
    if (!token) return refused;
    try {
      const raw = await this.get(readEndpoint(record.endpointUrl)!, token, signal);
      const current = this.store.byId(id);
      if (!current || !this.authorized(who) || !this.allows(current, who) || current.readRevision !== record.readRevision) return refused;
      this.store.noteRead(id, true);
      const clean = raw.split(token).join("<redacted>");
      return { outcome: "ok", text: clean.length > 20_000 ? clean.slice(0, 20_000) + "\n[truncated]" : clean };
    } catch {
      signal?.throwIfAborted();
      if (this.store.byId(id)?.readRevision === record.readRevision) this.store.noteRead(id, false);
      return { outcome: "failed", isError: true, text: "The organisation source could not be read. Ask the connection admin to check the endpoint and credential." };
    }
  }
}
