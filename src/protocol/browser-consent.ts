import { createPublicKey, randomUUID, sign, verify, type KeyObject } from "node:crypto";
import type { BrowserRequest } from "./index.ts";

const ttl = 60_000;
interface Proof { nonce: string; expires: number; signature: string }
type Wire = BrowserRequest & { consent?: Proof };
function payload(request: BrowserRequest, boot: string, nonce: string, expires: number) {
  return Buffer.from(JSON.stringify(["browser-consent-v1", boot, nonce, expires, request]));
}

export function signAction(request: BrowserRequest, boot: string, key: KeyObject, now = Date.now()): Wire {
  if (!boot || request.op !== "act" || request.confirmed !== true) throw new Error("No approved browser action");
  const nonce = randomUUID(), expires = now + ttl;
  const signature = sign(null, payload(request, boot, nonce, expires), key).toString("base64");
  return { ...request, consent: { nonce, expires, signature } };
}

/** Only a host signature can attest to a grant. A Box bearer token authorizes transport. */
export class BrowserConsent {
  private readonly seen = new Map<string, number>();
  constructor(private readonly boot: string, private readonly publicKey?: string) {}

  consume(body: Wire, now = Date.now()): boolean {
    const { consent, ...request } = body;
    if (consent === undefined && !request.confirmed && request.inputApproval === undefined && request.approvedFinding === undefined) return true;
    if (!consent || !this.publicKey || request.op !== "act" || request.confirmed !== true) return false;
    const { nonce, expires, signature } = consent;
    if (!Number.isSafeInteger(expires) || expires <= now || expires > now + ttl || this.seen.has(nonce)) return false;
    try {
      const key = createPublicKey({ key: Buffer.from(this.publicKey, "base64"), format: "der", type: "spki" });
      if (!verify(null, payload(request, this.boot, nonce, expires), key, Buffer.from(signature, "base64"))) return false;
    } catch { return false; }
    for (const [id, expiry] of this.seen) if (expiry <= now) this.seen.delete(id);
    this.seen.set(nonce, expires);
    return true;
  }
}
