/**
 * A person's phones on the page (docs/110 §4, INV-2214): Settings → Mine → Phones. Internal routes,
 * like the token routes beside them; the phone itself uses `/api/v1` (client-api/auth.ts).
 *
 * - `POST /api/devices/pairing`: a pairing code and its QR code, for two minutes, once. Only after a
 *   sign-in in the last ten minutes (recent-sign-in.ts): a copied cookie must not become a phone that
 *   stays signed in for months. An older one is answered `sign-in-again` with `signIn`, the ways to sign
 *   in and come back. The QR code holds `lumenbox://pair#server=<origin>&code=<code>` — in the
 *   fragment, so nothing on the way logs it. A personal installation with phone access on shows the
 *   relay's instead (`lumenbox://pair#hostPub=…&relay=…&route=…&pairSecret=…`, phone-relay.ts).
 * - `GET /api/devices`: the person's signed-in devices. Never a token.
 * - `POST /api/devices/remove` (`id`): ends one — the person's own, or anyone's for an Admin.
 *
 * Any role may pair a phone: a device credential never raises what its person may do.
 */

import { type Principals, type Role, roleAtLeast, soleAdmin } from "../host/principals.ts";
import { type ApiError, apiError } from "./api-error.ts";
import type { DeviceView } from "./device-credentials.ts";
import type { PairingFor } from "./device-sign-in.ts";
import { QR_MAX_BYTES, qrSvg } from "./qr.ts";
import type { SignInAgainWay } from "./sign-in.ts";

/** The page with the panel that connects a phone open: where a sign-in made for it comes back to (next-phone-code-ui.ts). */
export const CONNECT_PHONE_ADDRESS = "/?connect=phone";

export interface DeviceRouteDeps {
  readJson(): Promise<Record<string, unknown>>;
  /** Who is signed in; absent for the installation's own credential (the operator). */
  userId: string | undefined;
  role: Role;
  principals: Pick<Principals, "list" | "resolve" | "isKnown">;
  devices: {
    showPairing(pairing: PairingFor, by: string): { code: string; expiresAt: number };
    list(principalId: string): DeviceView[];
    remove(id: string, by: string, may: (device: { principalId: string }) => boolean): boolean;
  };
  freshSignIn(): { ok: true; signedInAt?: string } | { ok: false; error: ApiError };
  /** Where to sign in again and be back at `next` (sign-in.ts); the page only follows it. */
  signInAgain?(next: string): SignInAgainWay[];
  publicUrl(): string | undefined;
  /**
   * A personal installation's phones (docs/110 §3, INV-2327): `on`, they pair through the encrypted relay
   * (phone-relay.ts) and this mints the QR code; off, with no public address either, the page says how to
   * turn phone access on. Absent in an organisation, which pairs through its public address.
   */
  lan?: { ownerId: string; state: string; change(enabled: boolean): Promise<ApiError | undefined> };
  relaySettings?: {
    ownerId: string;
    url: string | null;
    connected: boolean;
    state?: "off" | "connecting" | "connected" | "error";
    error?: string;
    locked: boolean;
    set(url: string | null): Promise<ApiError | undefined>;
  };
  relay?: { on: false } | { on: true; pair(pairing: PairingFor, by: string): { link: string; expiresAt: string; qrSvg: string } | ApiError };
}

type Answer = { status: number; body: unknown };

export async function deviceRoute(route: string, deps: DeviceRouteDeps): Promise<Answer | undefined> {
  if (
    route !== "POST /api/devices/lan" &&
    route !== "POST /api/devices/relay" &&
    route !== "GET /api/devices" &&
    route !== "POST /api/devices/pairing" &&
    route !== "POST /api/devices/remove"
  ) return undefined;
  // Nobody signed in is the installation's one Admin (INV-1681), as for tokens.
  const me = deps.userId === undefined ? soleAdmin(deps.principals.list()) : deps.principals.isKnown(deps.userId) ? deps.principals.resolve(deps.userId).id : undefined;
  if (me === undefined) return { status: 400, body: apiError("token-needs-person", { admins: deps.principals.list().filter(person => person.role === "admin").length }) };

  const lan = deps.role === "admin" && deps.lan?.ownerId === me ? deps.lan : undefined;
  const relaySettings = deps.role === "admin" && deps.relaySettings?.ownerId === me ? deps.relaySettings : undefined;
  const relayView = (s: NonNullable<DeviceRouteDeps["relaySettings"]>) => ({
    url: s.url,
    connected: s.connected,
    ...(s.state !== undefined ? { state: s.state } : {}),
    ...(s.error !== undefined ? { error: s.error } : {}),
    locked: s.locked,
  });
  if (route === "GET /api/devices") {
    return {
      status: 200,
      body: {
        devices: deps.devices.list(me),
        ...(lan ? { lan: lan.state } : {}),
        ...(relaySettings ? { relay: relayView(relaySettings) } : {}),
      },
    };
  }

  if (route === "POST /api/devices/remove") {
    const body = await deps.readJson().catch(() => undefined);
    if (body === undefined || body === null || typeof body !== "object" || Array.isArray(body)) return { status: 400, body: apiError("body-invalid") };
    const isAdmin = roleAtLeast(deps.role, "admin");
    const done = deps.devices.remove(String(body.id ?? ""), deps.userId ?? "operator", device => isAdmin || device.principalId === me);
    return done ? { status: 200, body: { removed: true } } : { status: 404, body: apiError("device-unknown") };
  }

  const fresh = deps.freshSignIn();
  if (!fresh.ok) return { status: 403, body: { ...fresh.error, ...(deps.signInAgain ? { signIn: deps.signInAgain(CONNECT_PHONE_ADDRESS) } : {}) } };
  if (route === "POST /api/devices/lan") {
    if (!lan) return { status: 403, body: apiError("phone-lan-owner") };
    const body = await deps.readJson().catch(() => undefined);
    if (typeof body?.enabled !== "boolean") return { status: 400, body: apiError("body-invalid") };
    const error = await lan.change(body.enabled);
    return error ? { status: 503, body: error } : { status: 200, body: { enabled: body.enabled } };
  }
  if (route === "POST /api/devices/relay") {
    if (!relaySettings) return { status: 403, body: apiError("phone-lan-owner") };
    const body = await deps.readJson().catch(() => undefined);
    if (body === undefined || body === null || typeof body !== "object" || Array.isArray(body)) return { status: 400, body: apiError("body-invalid") };
    if (body.url !== null && typeof body.url !== "string") return { status: 400, body: apiError("body-invalid") };
    const error = await relaySettings.set(body.url);
    if (error) {
      const status = error.code === "phone-relay-env-locked" ? 409 : error.code === "phone-relay-invalid" || error.code === "phone-relay-too-long" ? 400 : 503;
      return { status, body: error };
    }
    return { status: 200, body: relayView(relaySettings) };
  }
  if (lan && lan.state !== "on") return { status: 503, body: apiError(lan.state === "offline" ? "phone-lan-network" : "phone-lan-off") };
  const pairing: PairingFor = deps.userId === undefined
    ? { principalId: me, identity: me, via: "person" }
    : { principalId: me, identity: deps.userId, via: "sign-in", ...(fresh.signedInAt !== undefined ? { signedInAt: fresh.signedInAt } : {}) };
  if (deps.relay?.on === true) {
    const shown = deps.relay.pair(pairing, deps.userId ?? "operator");
    return "code" in shown ? { status: 503, body: shown } : { status: 200, body: shown };
  }
  const origin = deps.publicUrl()?.trim().replace(/\/+$/, "") ?? "";
  // The phone needs an address it can reach: this installation's public one, or (personal) the relay.
  if (origin === "") return { status: 503, body: apiError(deps.relay !== undefined ? "phone-access-off" : "public-url-unset") };
  // And one a QR code can hold with the code beside it (43 characters): refused before any code is made.
  const linkOf = (code: string) => `lumenbox://pair#server=${encodeURIComponent(origin)}&code=${code}`;
  if (Buffer.byteLength(linkOf("x".repeat(43))) > QR_MAX_BYTES) return { status: 503, body: apiError("public-url-too-long", { bytes: QR_MAX_BYTES }) };
  let shown: { code: string; expiresAt: number };
  try { shown = deps.devices.showPairing(pairing, deps.userId ?? "operator"); }
  catch { return { status: 503, body: apiError("admin-ledger-failed") }; } // its line in tokens.jsonl could not be written: the code is never shown (INV-2313)
  const link = linkOf(shown.code);
  return { status: 200, body: { link, expiresAt: new Date(shown.expiresAt).toISOString(), qrSvg: qrSvg(link) } };
}
