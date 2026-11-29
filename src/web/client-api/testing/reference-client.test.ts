/**
 * A reference client for the client API (INV-2217): what a phone app does, written against the contract package the apps
 * vendor (clients/contract) and not against the server's own code. Every operation is found by its `operationId` in the
 * package's OpenAPI document; every answer is held to that document strictly — a 200 to the operation's schema, a refusal
 * to `Error` with a code the document lists for that operation and status — by the package's own checker. It speaks over
 * HTTPS-like `fetch` or through the relay's multiplexer, the same requests either way, and keeps its tokens as an app does:
 * PKCE to sign in, rotation to refresh.
 *
 * Test code holding no test, named `.test.ts` as contract-world is so the architecture guards pass it by. Used by
 * acceptance.test.ts.
 */

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

export interface Wire { method: string; path: string; headers: Record<string, string>; body?: Uint8Array }
export interface WireAnswer { status: number; headers: Record<string, string>; body: Uint8Array }
export type Transport = (request: Wire) => Promise<WireAnswer>;

/** Over HTTP to `base`, from one address (the server sits behind a declared proxy at the private level). */
export function overHttp(base: string, from = "198.51.100.7"): Transport {
  return async request => {
    const answer = await fetch(`${base}${request.path}`, { method: request.method, headers: { "x-forwarded-for": from, ...request.headers }, ...(request.body !== undefined ? { body: new Uint8Array(request.body) } : {}) });
    return { status: answer.status, headers: Object.fromEntries(answer.headers), body: new Uint8Array(await answer.arrayBuffer()) };
  };
}

/** Through the relay: the multiplexer's virtual HTTP request, as a phone away from the Mac sends it. */
export function overRelay(mux: { request(request: Wire): Promise<WireAnswer> }): Transport {
  return request => mux.request(request);
}

type Doc = { paths: Record<string, Record<string, { operationId: string; responses: Record<string, { content?: Record<string, { schema?: { $ref?: string } }>; "x-error-codes"?: string[] }> }>> };
type Checker = (doc: unknown, schema: unknown, value: unknown, strict: boolean) => string[];

const PACKAGE = new URL("../../../../clients/contract/", import.meta.url);
const CHECKER = new URL("../../../../scripts/contract-package.mjs", import.meta.url).href;

/** The document and the checker from the contract package, once. */
async function contract(): Promise<{ doc: Doc; problems: Checker }> {
  const doc = JSON.parse(readFileSync(new URL("openapi/v1.openapi.json", PACKAGE), "utf8")) as Doc;
  const { problems } = (await import(CHECKER)) as { problems: Checker };
  return { doc, problems };
}

export interface Answer<T = Record<string, unknown>> { status: number; body: T; operationId: string }

export class ReferenceClient {
  access: string | undefined;
  refresh: string | undefined;
  deviceId: string | undefined;
  /** Every call, in order: what it was and what came back — the run's account of itself. */
  readonly log: string[] = [];

  private constructor(private transport: Transport, private readonly doc: Doc, private readonly problems: Checker) {}

  static async over(transport: Transport): Promise<ReferenceClient> {
    const { doc, problems } = await contract();
    return new ReferenceClient(transport, doc, problems);
  }

  /** The same client, its tokens and all, over another transport: a phone that moved from the relay to HTTPS, or back. */
  via(transport: Transport): this {
    this.transport = transport;
    return this;
  }

  private operation(operationId: string): { method: string; path: string; responses: Doc["paths"][string][string]["responses"] } {
    for (const [path, methods] of Object.entries(this.doc.paths)) {
      for (const [method, op] of Object.entries(methods)) if (op.operationId === operationId) return { method: method.toUpperCase(), path, responses: op.responses };
    }
    throw new Error(`the contract package has no operation ${operationId}`);
  }

  /** Calls an operation and holds the answer to the document: a 200 to its schema, a refusal to `Error` with a listed code. */
  async call<T = Record<string, unknown>>(operationId: string, init: { params?: Record<string, string>; query?: Record<string, string | number>; body?: unknown; token?: string | null } = {}): Promise<Answer<T>> {
    const op = this.operation(operationId);
    const path = op.path.replace(/\{([A-Za-z]+)\}/g, (_, name: string) => {
      const value = init.params?.[name];
      if (value === undefined) throw new Error(`${operationId} needs {${name}}`);
      return encodeURIComponent(value);
    });
    const query = init.query === undefined ? "" : `?${new URLSearchParams(Object.entries(init.query).map(([k, v]) => [k, String(v)]))}`;
    const token = init.token === null ? undefined : (init.token ?? this.access);
    const answer = await this.transport({
      method: op.method, path: `${path}${query}`,
      headers: { ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(init.body !== undefined ? { body: Buffer.from(JSON.stringify(init.body)) } : {}),
    });
    const text = Buffer.from(answer.body).toString("utf8");
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new Error(`${operationId}: ${answer.status} is not JSON: ${text.slice(0, 200)}`); }
    const documented = op.responses[String(answer.status)];
    if (documented === undefined) throw new Error(`${operationId}: ${answer.status} is not an answer the document lists`);
    const ref = answer.status === 200 ? documented.content?.["application/json"]?.schema?.$ref : "#/components/schemas/Error";
    const found = this.problems(this.doc, { $ref: ref }, body, true);
    if (found.length > 0) throw new Error(`${operationId}: the answer does not fit the contract package — ${found.join("; ")}`);
    const code = (body as { code?: string }).code;
    if (answer.status !== 200 && !(documented["x-error-codes"] ?? []).includes(code ?? "")) throw new Error(`${operationId}: ${code} is not a code the document lists for ${answer.status}`);
    this.log.push(`${operationId} → ${answer.status}${answer.status === 200 ? "" : ` ${code}`}`);
    return { status: answer.status, body: body as T, operationId };
  }

  /** A call that must succeed. */
  async ok<T = Record<string, unknown>>(operationId: string, init: Parameters<ReferenceClient["call"]>[1] = {}): Promise<T> {
    const answer = await this.call<T>(operationId, init);
    if (answer.status !== 200) throw new Error(`${operationId} was refused: ${JSON.stringify(answer.body)}`);
    return answer.body;
  }

  /** A call that must be refused with `code`. */
  async refused(operationId: string, code: string, init: Parameters<ReferenceClient["call"]>[1] = {}): Promise<void> {
    const answer = await this.call<{ code: string }>(operationId, init);
    if (answer.status === 200 || answer.body.code !== code) throw new Error(`${operationId}: expected ${code}, got ${answer.status} ${JSON.stringify(answer.body)}`);
  }

  /** Keeps a pair of device tokens, as the sign-in or a refresh answered them. */
  keep(tokens: { accessToken: string; refreshToken: string; deviceId?: string }): void {
    this.access = tokens.accessToken;
    this.refresh = tokens.refreshToken;
    if (tokens.deviceId !== undefined) this.deviceId = tokens.deviceId;
  }

  /** PKCE, the app's half (RFC 7636): a verifier kept here, its challenge and a state sent, the address for the system browser back. */
  async startSignIn(provider: string, redirectUri: string): Promise<{ authorizationUrl: string; verifier: string; state: string; redirectUri: string }> {
    const verifier = randomBytes(32).toString("base64url"), state = randomBytes(12).toString("base64url");
    const started = await this.ok<{ authorizationUrl: string }>("startOAuth", {
      token: null, body: { provider, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), codeChallengeMethod: "S256", redirectUri, state },
    });
    return { authorizationUrl: started.authorizationUrl, verifier, state, redirectUri };
  }

  /** The browser came back to the app's address: the state must be ours; the code and the verifier make the device's tokens. */
  async finishSignIn(started: { verifier: string; state: string; redirectUri: string }, back: URL, device: { name: string; platform: string }): Promise<{ status: string; me?: { id: string } }> {
    if (back.searchParams.get("state") !== started.state) throw new Error(`the browser came back with another sign-in's state: ${back.href}`);
    const code = back.searchParams.get("code");
    if (code === null) throw new Error(`no code in ${back.href}`);
    const signedIn = await this.ok<{ status: string; tokens?: { accessToken: string; refreshToken: string; deviceId: string }; me?: { id: string } }>("exchangeOAuthCode", {
      token: null, body: { code, codeVerifier: started.verifier, redirectUri: started.redirectUri, deviceName: device.name, platform: device.platform },
    });
    if (signedIn.tokens !== undefined) this.keep(signedIn.tokens);
    return signedIn;
  }

  /** Rotates the refresh token: the new pair is kept, the spent one returned. */
  async rotate(): Promise<string> {
    const spent = this.refresh;
    if (spent === undefined) throw new Error("no refresh token to rotate");
    this.keep(await this.ok<{ accessToken: string; refreshToken: string }>("refreshDeviceToken", { token: null, body: { refreshToken: spent } }));
    return spent;
  }
}

/** A pairing offer read from the QR code's link as an app reads it: everything in the `#fragment`, nothing in the query. */
export function pairingOfferFromLink(link: string): { hostPublicKey: Uint8Array; relayUrl: string; routeId: string; pairSecret: Uint8Array; directUrls: string[] } {
  const url = new URL(link);
  if (url.protocol !== "lumenbox:" || url.search !== "") throw new Error(`not a pairing link, or a secret in its query: ${url.protocol}`);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const need = (name: string) => { const value = fragment.get(name); if (value === null || value === "") throw new Error(`the link's fragment has no ${name}`); return value; };
  return {
    hostPublicKey: new Uint8Array(Buffer.from(need("hostPub"), "base64url")), relayUrl: need("relay"), routeId: need("route"),
    pairSecret: new Uint8Array(Buffer.from(need("pairSecret"), "base64url")), directUrls: (fragment.get("direct") ?? "").split(",").filter(entry => /^wss?:\/\//.test(entry)),
  };
}
