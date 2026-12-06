/**
 * Which installation this is, to a phone that holds several (docs/123 §3, INV-2751): a stable `id`, and a
 * `name` for people. `/api/v1` `Meta.installation` carries both; Settings → Mine → Phones shows the name and
 * lets the Owner or an Admin change it.
 *
 * - **The id is a key's, not a string anybody could copy.** On a personal installation it is the fingerprint of
 *   the relay host key (`relay-host-key.json`, `installationIdOf`): the key a phone's QR code carried and every
 *   `Noise_IK` handshake proves, so a phone can check the id against the key it pinned. It does not change on a
 *   restart, on pairing again, or when phone access is turned on or off. With phone access off and no key yet,
 *   reading the id creates the key, so the id a local client read before is the one a phone gets later; only the
 *   public key's fingerprint ever leaves this module. On an organisation's server it is the installation's own
 *   box id (`box.json`, src/box/identity.ts), the identifier the server already has and its connect codes carry.
 * - **The name is a label.** By default this computer's name, or on an organisation the host of its public
 *   address (read before sign-in, so never the server's own machine name when an address is set). The Owner or
 *   an Admin may set another; clearing it goes back to the default. Nothing keys on it.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { installationIdOf, loadOrCreateHostIdentity } from "../mobile-relay/index.ts";

/** The name the Owner or an Admin gave the installation, when one did. */
export const INSTALLATION_NAME_FILE = "installation-name.json";
export const INSTALLATION_NAME_MAX = 60;

export interface InstallationIdentity {
  /** Stable for the life of the installation; differs between installations. */
  id(): string;
  /** What a person reads: the name given, or the default. */
  name(): string;
  /** Whether `name()` is one somebody gave, not the default. */
  named(): boolean;
  /** Gives the installation a name; `null` or blank goes back to the default. The name now. */
  rename(name: string | null): string;
}

/** This computer's name as the system has it, without the `.local` a Mac adds. */
export function machineName(): string {
  return hostname().replace(/\.local$/i, "").trim() || "LumenBox";
}

/** A name as kept: control characters out, runs of spaces as one, at most `INSTALLATION_NAME_MAX` characters; blank is none. */
export function cleanName(raw: string): string | undefined {
  const name = [...raw.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim()].slice(0, INSTALLATION_NAME_MAX).join("").trim();
  return name === "" ? undefined : name;
}

export function installationIdentity(deps: {
  home: string;
  mode(): "single-machine" | "organisation";
  /** The installation's own box id (`registry.box.id`). */
  ownBoxId: string;
  publicUrl?(): string | undefined;
  machineName?(): string;
}): InstallationIdentity {
  const file = join(deps.home, INSTALLATION_NAME_FILE);
  let given: string | undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { name?: unknown };
    given = typeof parsed.name === "string" ? cleanName(parsed.name) : undefined;
  } catch {
    // No name given yet, or a file nobody can read: the default stands.
  }
  let keyId: string | undefined;
  const fallback = (): string => {
    if (deps.mode() === "organisation") {
      try {
        const address = deps.publicUrl?.();
        if (address !== undefined && address !== "") return new URL(address).hostname;
      } catch {
        // An address that is not one: the machine's name instead.
      }
    }
    return (deps.machineName ?? machineName)();
  };
  return {
    id() {
      if (deps.mode() === "organisation") return deps.ownBoxId;
      keyId ??= installationIdOf(loadOrCreateHostIdentity(deps.home).keypair.publicKey);
      return keyId;
    },
    name: () => given ?? fallback(),
    named: () => given !== undefined,
    rename(name) {
      const next = name === null ? undefined : cleanName(name);
      if (next === undefined) rmSync(file, { force: true });
      else {
        mkdirSync(deps.home, { recursive: true });
        const temporary = `${file}.${process.pid}.tmp`;
        writeFileSync(temporary, `${JSON.stringify({ name: next }, null, 2)}\n`, { mode: 0o600 });
        renameSync(temporary, file);
      }
      given = next;
      return given ?? fallback();
    },
  };
}
