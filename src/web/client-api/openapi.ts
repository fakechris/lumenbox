/**
 * The OpenAPI 3.1 document of `/api/v1`, built from `schema.ts` and nothing else (docs/106 §4.1).
 * `docs/api/v1.openapi.json` is this function's output, written by
 * `node scripts/surface-ratchet.mjs --write-baseline`; `npm run arch` fails when the file and the
 * function disagree, and when the operations, fields or known values it holds lose anything.
 */

import { API_PREFIX, API_VERSION, ERRORS, OPERATIONS, SCHEMAS, SCOPES, commonErrors, type ApiErrorCode, type Operation, type Param } from "./schema.ts";

import { DELIVERABLE_TYPES } from "../../host/task-deliverables.ts";

type Json = Record<string, unknown>;

/** The conventions every client relies on (docs/106 §4.1), as the OpenAPI document states them. */
export const CONVENTIONS = [
  "LumenBox client API, v1 (docs/106 §4). Additions only inside v1: a new operation, a new optional field, a new known value — each raises the revision `GET /api/v1/meta` reports.",
  "",
  "Conventions, the same for every operation:",
  "- JSON, camelCase. Ids are opaque strings: compare them, never parse them. Times are RFC 3339 in UTC, to the second (`2026-11-28T10:00:00Z`).",
  "- A field with no value is absent, never null.",
  "- A client ignores fields it does not know.",
  "- A string listed with `x-extensible-enum` is an open enumeration: a client treats a value it does not know as \"other\", shows the item's plain words, and offers to open it on the page or the desktop app when it cannot act on it.",
  "- Lists take `?limit=` (1–100) and `?cursor=` and answer `{ items, nextCursor }`; `nextCursor` is absent on the last page.",
  "- Errors are `{ code, error, requestId }`: `code` is stable and is what a program reads; `error` is a sentence in the request's language (`Accept-Language`). Every answer carries `X-Request-Id`.",
  "- An unknown path answers 404 `api-operation-unknown`; a known path with a method it does not take, 405 `api-method-not-allowed`. A resource the caller may not see answers 404 exactly as one that does not exist.",
  "- Cacheable reads carry `ETag`; a request with a matching `If-None-Match` answers 304 with no body.",
  "- Every `POST` except the uncached reads `exportMessages` and `describePairingCode` accepts `Idempotency-Key`: a repeat within 24 hours with the same body answers the first answer —",
  "  within 30 seconds, from memory only, for an operation whose answer or request holds a secret (`x-secret-answer`: a token, or a secret for the vault).",
  "- 429 carries `Retry-After` in seconds.",
  "- A deprecated operation answers with `Deprecation` and `Sunset` headers for a full release line before it goes. Operations listed in `meta.preview` may change in any release.",
  "",
  "Credentials (`Authorization: Bearer`): a personal token (`lbxp_…`) is a person's own script; a service token (`lbxs_…`) is an integration an Admin named, limited to its view;",
  "a device credential (`lbxd_…`, fifteen minutes, renewed with its refresh token `lbxr_…` at `POST /auth/refresh`) is a person's phone or desktop client.",
  "A request body is JSON: a field the operation does not take is refused (`api-param-unknown`), and `null` is the same as absent.",
  "What a call may do is the person's role, intersected with the token's scopes, intersected with what that person may see; a token never raises anything.",
  "Cross-origin browser calls are not answered with CORS headers.",
].join("\n");

const errorBody = { "application/json": { schema: { $ref: "#/components/schemas/Error" } } };
const requestIdHeader = { "X-Request-Id": { description: "Names this request in the server's log.", schema: { type: "string" } } };

/** One response per status, listing every code it may carry: what a contract test answers for one by one. */
function errorResponses(codes: readonly ApiErrorCode[]): Json {
  const byStatus = new Map<number, ApiErrorCode[]>();
  for (const code of codes) byStatus.set(ERRORS[code].status, [...(byStatus.get(ERRORS[code].status) ?? []), code]);
  const out: Json = {};
  for (const [status, list] of [...byStatus].sort(([a], [b]) => a - b)) {
    out[String(status)] = {
      description: list.map(code => `\`${code}\`: ${ERRORS[code].meaning}`).join("\n"),
      "x-error-codes": list,
      headers: status === 429 ? { ...requestIdHeader, "Retry-After": { description: "Seconds to wait.", schema: { type: "integer" } } } : requestIdHeader,
      content: errorBody,
    };
  }
  return out;
}

function parameter(where: "path" | "query", param: Param): Json {
  return { name: param.name, in: where, required: where === "path" || param.required === true, description: param.description, schema: param.schema };
}

function operationOf(operation: Operation): Json {
  const params = [
    ...(operation.pathParams ?? []).map(param => parameter("path", param)),
    ...(operation.query ?? []).map(param => parameter("query", param)),
    // Only the durable stream resumes: a conversation's live stream replays nothing (docs/110 §2).
    ...(operation.stream === true && operation.response === "ChangeRecord" ? [{
      name: "Last-Event-ID", in: "header", required: false, description: "The `id` of the last event this client read: the stream replays what changed since.", schema: { type: "string" },
    }] : []),
    ...(operation.method === "GET" && operation.stream !== true && operation.download !== true && operation.secret !== true
      ? [{ name: "If-None-Match", in: "header", required: false, description: "An `ETag` this client holds: 304 when it still matches.", schema: { type: "string" } }] : []),
    ...(operation.method === "POST" && !operation.freshRead ? [{
      name: "Idempotency-Key", in: "header", required: operation.idempotencyRequired === true, schema: { type: "string" },
      description: operation.secret === true
        ? "A key the client keeps for this request: a repeat within 30 seconds answers the first answer (held in memory only: the answer or the request holds a secret)."
        : "A key the client keeps for this request: a repeat within 24 hours answers the first answer.",
    }] : []),
  ];
  const scope = operation.scope === undefined ? (operation.auth === "none" ? "No credential needed." : "Any credential.") : `Scope \`${operation.scope}\`.`;
  return {
    operationId: operation.operationId,
    summary: operation.summary,
    description: `${operation.description}\n\n${scope}`,
    tags: [operation.tier === "preview" ? "preview" : "stable"],
    security: operation.auth === "none" ? [] : [{ bearer: [] }],
    "x-scope": operation.scope ?? (operation.auth === "none" ? "none" : "any"),
    "x-tier": operation.tier,
    ...(params.length > 0 ? { parameters: params } : {}),
    ...(operation.requestBody !== undefined ? { requestBody: { required: true, content: { "application/json": { schema: { $ref: `#/components/schemas/${operation.requestBody}` } } } } } : {}),
    ...(operation.upload === true ? { requestBody: { required: true, content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } } } : {}),
    ...(operation.secret === true ? { "x-secret-answer": true } : {}),
    responses: {
      200: operation.download === true ? {
        description: "The file's bytes.",
        headers: { ...requestIdHeader, "X-Content-SHA256": { description: "The SHA-256 of the bytes, hex.", schema: { type: "string" } } },
        // Each type it may be sent as (task-deliverables.ts): a generated client refuses a `Content-Type` the document does not name.
        content: Object.fromEntries(DELIVERABLE_TYPES.map(type => [type.split(";")[0]!, { schema: { type: "string", format: "binary" } }])),
      } : operation.stream === true ? {
        description: operation.response === "ChangeRecord" ? `Server-sent events; each \`change\` event's data is a \`${operation.response}\`.` : `Server-sent events; each event's data is a \`${operation.response}\`.`,
        headers: requestIdHeader,
        content: { "text/event-stream": { schema: { type: "string" } } },
        "x-event-data": { $ref: `#/components/schemas/${operation.response}` },
      } : {
        description: SCHEMAS[operation.response].description,
        headers: {
          ...requestIdHeader, ...(operation.method === "GET" && operation.secret !== true ? { ETag: { description: "Send it back as `If-None-Match`.", schema: { type: "string" } } } : {}),
          ...(operation.secret === true ? { "Cache-Control": { description: "`no-store`: the answer or the request holds a secret.", schema: { type: "string" } } } : {}),
        },
        content: { "application/json": { schema: { $ref: `#/components/schemas/${operation.response}` } } },
      },
      ...(operation.method === "GET" && operation.stream !== true && operation.download !== true && operation.secret !== true ? { 304: { description: "Unchanged since the `ETag` in `If-None-Match`.", headers: requestIdHeader } } : {}),
      ...errorResponses(commonErrors(operation)),
    },
  };
}

/** The whole document, deterministic: the same schema gives the same bytes. */
export function openApiDocument(): Json {
  const paths: Json = {};
  for (const operation of OPERATIONS) {
    const path = `${API_PREFIX}${operation.path}`;
    paths[path] = { ...(paths[path] as Json | undefined), [operation.method.toLowerCase()]: operationOf(operation) };
  }
  return {
    openapi: "3.1.0",
    info: { title: "LumenBox client API", version: API_VERSION, description: CONVENTIONS, license: { name: "GPL-3.0-only", identifier: "GPL-3.0-only" } },
    tags: [{ name: "stable", description: "Changes by addition only inside v1 (docs/106 §1)." }, { name: "preview", description: "May change in any release; listed in `meta.preview`." }],
    paths,
    components: {
      securitySchemes: {
        bearer: {
          type: "http", scheme: "bearer",
          description: `A personal token (\`lbxp_…\`), a service token (\`lbxs_…\`) or a device's access token (\`lbxd_…\`). Scopes:\n${Object.entries(SCOPES).map(([scope, what]) => `- \`${scope}\`: ${what}`).join("\n")}`,
        },
      },
      schemas: SCHEMAS,
    },
  };
}

/** The file's text: two-space JSON and a newline, as the repository writes JSON. */
export function openApiText(): string {
  return `${JSON.stringify(openApiDocument(), null, 2)}\n`;
}
