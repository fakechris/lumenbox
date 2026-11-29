import { apiError } from "./api-error.ts";
import { recorded, type AdminItem, type WriteAdminAct } from "../host/admin-ledger.ts";
import { unrecorded, type Refusal } from "./admin-act.ts";
import type {
  WorkGovernance,
  GovernanceAdapter,
  GovernanceAction,
  GovernedResource,
  DisposalAudit,
} from "../host/work-governance.ts";

/** One item of a disposal as the administration ledger names it: never more of a title than a line needs. */
const itemOf = (row: GovernedResource): AdminItem => ({
  kind: row.kind, title: row.title.slice(0, 120), ...(row.boxId ? { box: row.boxId } : {}), ...(row.agentId ? { agent: row.agentId } : {}),
});

/**
 * A bulk disposal on the administration ledger (docs/111 §7, INV-2366): `work.dispose` names every item and what is to
 * be done to it, written before the first is barred; it is a change, so when it cannot be written nothing is done and
 * the answer is `admin-ledger-failed`. `work.dispose-result` says what came of each item afterwards; by then the
 * disposal has happened, so a failed write is logged and the operation's own ledger still holds the outcome.
 */
function disposalAudit(write: WriteAdminAct, log: (line: string) => void): DisposalAudit & { refusal(): Refusal | undefined } {
  let refusal: Refusal | undefined;
  return {
    refusal: () => refusal,
    before(operation, selections) {
      refusal = unrecorded(write, { act: "work.dispose", operation: operation.id, items: selections.map(({ row, action }) => ({ ...itemOf(row), action })) });
      if (refusal) throw Error("The administration record could not be written; nothing was disposed.");
    },
    after(operation, keys) {
      const items = operation.selections.filter(({ row }) => keys.includes(row.key)).map(({ row, action }) => {
        const result = operation.results.find(next => next.key === row.key);
        return { ...itemOf(row), action, outcome: result?.state ?? "requested", ...(result?.detail ? { detail: result.detail.slice(0, 200) } : {}) };
      });
      if (!recorded(write, { act: "work.dispose-result", operation: operation.id, items }))
        log(`audit: the outcome of work-management operation ${operation.id} could not be written to the administration ledger; work-governance.jsonl holds it`);
    },
  };
}
export async function governanceRoute(
  route: string,
  url: URL,
  deps: {
    service: WorkGovernance;
    adapter: () => GovernanceAdapter;
    refused: () => boolean;
    readJson: () => Promise<Record<string, unknown>>;
    by: string;
    /** The request's administration writer (server.ts `adminAct`): who, at which role, from where. */
    record: WriteAdminAct;
    log: (line: string) => void;
  },
) {
  if (
    ![
      "GET /api/work-management", "GET /api/work-management/operation",
      "GET /api/work-management/operations",
      "POST /api/work-management/preview",
      "POST /api/work-management/apply",
    ].includes(route)
  )
    return undefined;
  if (deps.refused()) return { status: 0, body: {} };
  const audit = disposalAudit(deps.record, deps.log);
  try {
    const adapter = deps.adapter();
    if (route === "GET /api/work-management/operation") return { status: 200, body: deps.service.operation(adapter, url.searchParams.get("id") ?? "", deps.by) };
    if (route === "GET /api/work-management/operations")
      return { status: 200, body: deps.service.operations(adapter, deps.by, { offset: Number(url.searchParams.get("offset") ?? 0) }) };
    if (route.startsWith("GET"))
      return {
        status: 200,
        body: await deps.service.list(adapter, {
          section: url.searchParams.get("section") ?? undefined,
          search: url.searchParams.get("search")?.slice(0, 200),
          offset: Number(url.searchParams.get("offset") ?? 0),
          limit: 50,
          archive: url.searchParams.get("archive") === "1",
        }),
      };
    const body = await deps.readJson();
    if (route.endsWith("preview"))
      return {
        status: 200,
        body: await deps.service.preview(
          adapter,
          body.choices as { key: string; action: GovernanceAction }[],
        ),
      };
    return {
      status: 200,
      body: await deps.service.execute(
        adapter,
        {
          token: String(body.token ?? ""),
          operationId: String(body.operationId ?? ""),
        },
        deps.by,
        audit,
      ),
    };
  } catch (error) {
    const refusal = audit.refusal();
    if (refusal) return refusal;
    return { status: 409, body: apiError("work-management-refused", { reason: error instanceof Error ? error.message : "unavailable" }) };
  }
}
