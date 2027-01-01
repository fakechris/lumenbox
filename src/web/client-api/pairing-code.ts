/**
 * `POST /auth/pair/describe`: what a code a phone scanned is, before the person confirms — which installation,
 * whose account, how long it still works — or which of three things is wrong with it. Nothing is spent. The same
 * answer, field for field, is what a Mac gives a phone inside the pairing channel (phone-relay.ts), so both
 * kinds of code have one confirmation page to fill. Every check is made here; a phone only shows the answer.
 */
import type { CodeLook } from "../../mobile-relay/ended-codes.ts";
import type { DeviceHolder } from "../device-credentials.ts";
import type { PairingFor } from "../device-sign-in.ts";
import type { Call, ClientApiDeps } from "./frame.ts";
import { apiTime } from "./times.ts";

/** What of the installation an answer says. */
export interface PairingCodeWorld {
  installation(): Record<string, unknown>;
  person(id: string): { name: string } | undefined;
  holds(holder: DeviceHolder): boolean;
}

/** Which installation this is, as `GET /meta` says it. */
export function installationOf(deps: Pick<ClientApiDeps, "installation" | "installationMode">) {
  const which = deps.installation?.();
  return { mode: deps.installationMode(), ...(which !== undefined ? { id: which.id, name: which.name } : {}) };
}

export function pairingCodeOf(look: CodeLook<PairingFor>, world: PairingCodeWorld, now = Date.now()) {
  // A code nobody showed here is told nothing about here.
  if (look.status === "unknown") return { status: look.status };
  const installation = world.installation();
  if (look.status !== "ready") return { status: look.status, installation };
  // The person was removed, or the sign-in taken from them, since the code was shown: pairing would be refused, so it is over already.
  const person = world.holds(look.holder) ? world.person(look.holder.principalId) : undefined;
  if (person === undefined) return { status: "expired", installation };
  return {
    status: "ready", installation, account: { name: person.name },
    expiresInSeconds: Math.max(0, Math.floor((look.expiresAt - now) / 1000)), expiresAt: apiTime(new Date(look.expiresAt).toISOString()),
  };
}

export function describePairingCode(call: Call) {
  const { devices } = call.deps, look = devices.lookAtPairing(String(call.body.code));
  // A guess is a sign-in try, as it is at the pairing; a code that was one of ours is not a guess.
  if (look.status === "unknown") call.signInFailed("pairing-code");
  return pairingCodeOf(look, { installation: () => installationOf(call.deps), person: call.deps.person, holds: devices.holds });
}
