/**
 * Where an installation sends its wake-ups (docs/110 §5): `AGENTBOX_PUSH_GATEWAY_URL`, read in
 * src/config.ts and parsed here, or LumenBox's own gateway. A white-label build re-signed under a
 * customer's store identity points it at the customer's gateway.
 *
 * A wake carries a phone's push capability, so it goes over HTTPS; plain HTTP only to this machine
 * (a gateway on loopback, a test's stand-in).
 */

export const DEFAULT_PUSH_GATEWAY_URL = "https://push.lumenbox.com";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The gateway's origin, or why the value given cannot be one. Unset or blank: LumenBox's own. */
export function parsePushGatewayUrl(raw: string | undefined): { url: string } | { error: string } {
  const given = raw?.trim() || DEFAULT_PUSH_GATEWAY_URL;
  let parsed: URL;
  try {
    parsed = new URL(given);
  } catch {
    return { error: `AGENTBOX_PUSH_GATEWAY_URL is not an address: ${given}` };
  }
  if (parsed.protocol === "https:" || (parsed.protocol === "http:" && LOOPBACK.has(parsed.hostname))) return { url: parsed.origin };
  return { error: `AGENTBOX_PUSH_GATEWAY_URL must be https:// (http:// only on this machine): ${given}` };
}
