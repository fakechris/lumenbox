/**
 * The one-time move of a personal installation's own-box secret grants to everyone (INV-2792, INV-2808).
 *
 * Before 0.4.24 a secret saved as "Personal" by the signed-out operator was granted to `box:<id>`,
 * which no agent's grant check matches, so no agent could use it. On a personal installation there
 * is one person, so the fix is to grant those secrets to `*` — but only there, and only for this
 * installation's own box:
 *
 *   - An organisation installation is never touched. There a `box:` grant names one member's or one
 *     team's sandbox, and turning it into `*` hands that secret to every agent and every person.
 *   - Another box's grant is never touched, nor a secret a connector owns: a connector's key is read by
 *     the connector, not through a grant, and stays where its owner put it.
 *   - It runs once, at start, never from a page read. What it moved — secret ids and holders, never a
 *     value — is one line in `vault-migrations.jsonl` beside the vault, and that line is also what says
 *     it ran: a second start reads it and does nothing, so a later own-box grant stays as it was saved.
 *   - It neither moves nor records anything when the vault file could not be read, and it moves nothing
 *     when the record cannot be read or written: that is an error for the start to log, not "not run".
 */

import { chmodSync, closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendLineDurably } from "./jsonl.ts";
import { vaultPath, type Vault } from "./vault.ts";

export const PERSONAL_BOX_GRANTS = "personal-box-grants";

/** Where one-time vault migrations record what they changed: beside the vault file. */
export function vaultMigrationsPath(): string {
  return join(dirname(vaultPath()), "vault-migrations.jsonl");
}

export interface GrantMove {
  secretId: string;
  from: string;
  to: string;
}

export interface PersonalBoxGrantsInput {
  /** True only on a single-machine installation; an organisation never gets this migration. */
  personal: boolean;
  /** This installation's own box: the only `box:` holder that is moved. */
  installationBoxId: string;
  /** Secrets a connector owns; they keep their grants. */
  connectorSecretIds: Iterable<string>;
  ledger?: string;
  now?: Date;
  log?: (line: string) => void;
}

/** Every secret a connector owns: a custom connector's keys and an organisation connector's member bindings. */
export function connectorSecretIds(
  custom: { listAll(): readonly { secretIds: readonly string[] }[] },
  org: { listAll(): readonly { memberBindings: Record<string, { secretId?: string }> }[] }
): Set<string> {
  const ids = new Set(custom.listAll().flatMap(item => item.secretIds));
  for (const record of org.listAll()) {
    for (const binding of Object.values(record.memberBindings)) if (binding.secretId !== undefined) ids.add(binding.secretId);
  }
  return ids;
}

function ledgerHas(path: string, name: string): boolean {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    // No record is "not run"; a record that cannot be read (EACCES, EISDIR, …) is not, and is said so.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  return text.split("\n").some(line => {
    try {
      return (JSON.parse(line) as { migration?: unknown }).migration === name;
    } catch {
      return false; // a torn line is not a record that it ran
    }
  });
}

/** Moves this personal installation's own-box grants to `*`, once. Returns whether it ran and what it moved. */
export function migratePersonalBoxGrants(vault: Vault, input: PersonalBoxGrantsInput): { ran: boolean; moved: GrantMove[] } {
  if (!input.personal || input.installationBoxId === "") return { ran: false, moved: [] };
  const ledger = input.ledger ?? vaultMigrationsPath();
  if (ledgerHas(ledger, PERSONAL_BOX_GRANTS)) return { ran: false, moved: [] };
  if (vault.loadFailed()) {
    // What is held is not what is stored: nothing is moved and nothing recorded, so the next start that reads the vault runs it.
    input.log?.(`vault: the vault file could not be read; ${PERSONAL_BOX_GRANTS} not run and not recorded`);
    return { ran: false, moved: [] };
  }
  // The record must be writable before any grant changes: a move nobody can record would run again on every start.
  mkdirSync(dirname(ledger), { recursive: true });
  closeSync(openSync(ledger, "a", 0o600));
  const own = `box:${input.installationBoxId}`;
  const keep = new Set(input.connectorSecretIds);
  const moved: GrantMove[] = [];
  for (const secret of vault.list()) {
    if (keep.has(secret.id) || !secret.grants.some(grant => grant.holder === own)) continue;
    vault.setSecret({ id: secret.id, grants: secret.grants.map(grant => (grant.holder === own ? { ...grant, holder: "*" } : grant)) });
    moved.push({ secretId: secret.id, from: own, to: "*" });
  }
  // Written after the grants: a crash between the two runs it again, and a grant already at `*` is not moved twice.
  const at = (input.now ?? new Date()).toISOString();
  appendLineDurably(ledger, JSON.stringify({ migration: PERSONAL_BOX_GRANTS, at, installationBoxId: input.installationBoxId, moved }));
  chmodSync(ledger, 0o600);
  input.log?.(`vault: ${moved.length} personal secret(s) granted to box:${input.installationBoxId} now granted to every agent here (${PERSONAL_BOX_GRANTS}, recorded in ${ledger})`);
  return { ran: true, moved };
}
