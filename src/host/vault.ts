import { controlText, appendOrg } from "./org-db.ts";
/**
 * The credential vault: named secrets, granted to who may use them, used only where
 * the person said they may be.
 *
 * The framework this answers to asks for a keychain that is scope-granted, short-lived,
 * revocable, kept out of the prompt, and audited. This is the smallest thing that is
 * all of those and honest about its boundary. By default a secret is delivered only through
 * `RunOnHost` / `local_run`, which run on the operator's own machine, outside the box — so the value
 * reaches a `git push` or a `gh` call without ever being written into a file, an environment, or a
 * dotfile inside the container. A secret the agent needs *inside* its sandbox (a CLI it installed
 * there) is the person's choice, per secret (INV-2496): a grant marked `sandbox` lets that agent's
 * sandbox command name it, and the value is then in that one command's process environment (or its
 * stdin) while it runs — a program there can read it, and what the program then does with it is the
 * program's. The host writes it to no file in the box, no saved shell state, no job record, no prompt.
 *
 * A Grant is the Scope seed. Today a holder is an agent, a principal, or everyone, and
 * the only capability is "use this secret". The shape — holder, resource, expiry — is
 * the one the wider Scope object will grow into, so the data written now does not have
 * to be migrated when it does.
 *
 * ~/.agentbox/vault.json, 0600. Values live here and are never returned by any read
 * path; a list shows a secret's name, description and grants, never its value. Every
 * resolution — allowed or refused — is appended to an audit log, because a credential
 * whose use leaves no trace is the thing an audit exists to prevent.
 */

import { commandId, internalName, matchesMember, commandName } from "./vault-names.ts";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";
import { Notifier } from "./notifier.ts";

/**
 * Who may use a secret.
 *
 * - `agent:<id>` — one agent, whichever person is driving it.
 * - `principal:<id>` — any agent a given person is driving.
 * - `*` — any agent. The broadest, and the one to reach for last.
 */
export type GrantHolder = string;

export interface Grant {
  holder: GrantHolder;
  /** ISO instant after which the grant is dead. Absent means it does not expire. */
  expiresAt?: string;
  /**
   * The person also let the holder's sandbox commands use it (INV-2496): the value is placed in that one
   * command's environment, so a program running in the sandbox can read it while the command runs. Absent:
   * commands on this computer only (RunOnHost, local_run) and the relay, as before.
   */
  sandbox?: true;
}

/** Where a secret is used: a command on this computer (and the relay), or a command in the agent's sandbox. */
export type SecretUse = "host" | "sandbox";

/**
 * What makes a secret an OAuth token rather than a pasted value (INV-422): the provider
 * it came from, how it was minted, when it dies, and what mints the next one. Read by the
 * OAuth gate only; the view a reader gets keeps the provider and the expiry and drops the
 * refresh token and the client secret, which are credentials themselves.
 */
export interface OAuthMeta {
  provider: string;
  kind: "authorization_code" | "client_credentials";
  /** ISO instant the access token stops working; absent when the provider did not say. */
  expiresAt?: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
}

export interface Secret {
  id: string;
  description: string;
  value: string;
  grants: Grant[];
  oauth?: OAuthMeta;
  /**
   * Where this secret may be typed into a web page (INV-402, docs/15 design C): host
   * names, exact or `*.example.com`. `browser_fill_secret` refuses any page whose host is
   * not listed, and refuses when the list is empty — a credential with no home is not
   * fillable anywhere, which is the safe reading of "nobody said where".
   */
  domains?: string[];
  /**
   * `git`: a credential for git over https (INV-1408). RunOnHost hands it to git through a
   * one-run credential helper for the hosts in `domains` (github.com when none are named)
   * instead of the command's environment, so a build script or a test under the same command
   * never reads it; only a command that is `gh` itself gets it as GH_TOKEN.
   */
  /**
   * Optional usable login username/account for website credentials (INV-2792).
   * Stored in vault.json alongside `value` and omitted from `SecretView` (`list()`),
   * while agents with a valid grant can retrieve it via `usernameOf`.
   */
  username?: string;
  kind?: "git";
}

/** A secret as a reader may see it: everything but the value. */
export interface SecretView {
  id: string;
  description: string;
  grants: Grant[];
  domains?: string[];
  kind?: "git";
  /** `refreshable`: the host can mint the next token itself (a refresh token, or client credentials), so an expiry is not the person's problem. */
  oauth?: { provider: string; kind: OAuthMeta["kind"]; expiresAt?: string; scopes?: string[]; refreshable?: true };
}

function oauthOfRaw(raw: unknown): OAuthMeta | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const meta = raw as Record<string, unknown>;
  if (typeof meta.provider !== "string" || (meta.kind !== "authorization_code" && meta.kind !== "client_credentials")) return undefined;
  const text = (key: string) => (typeof meta[key] === "string" && meta[key] !== "" ? { [key]: meta[key] as string } : {});
  return {
    provider: meta.provider,
    kind: meta.kind,
    ...text("expiresAt"),
    ...text("refreshToken"),
    ...text("clientId"),
    ...text("clientSecret"),
    ...(Array.isArray(meta.scopes) ? { scopes: meta.scopes.filter((s): s is string => typeof s === "string") } : {}),
  };
}

/**
 * A value that was replaced or deleted, kept only so redaction still hides it (INV-1186).
 * The transcript and kept results written while it was live still hold copies; forgetting
 * the value the moment it rotates would put those copies back in clear on the next request.
 * Never resolvable, never listed, and dropped after RETIRED_KEEP_MS.
 */
interface RetiredValue {
  id: string;
  value: string;
  until: string;
}

/** A command as the audit names it: its first three words, never its arguments past them (which may carry anything). */
export function firstWords(command: string): string {
  return command.trim().split(/\s+/).slice(0, 3).join(" ").slice(0, 80);
}

/** How long a rotated or deleted value is still redacted. */
export const RETIRED_KEEP_MS = 30 * 24 * 3_600_000;

interface VaultFile {
  secrets: Secret[];
  retired?: RetiredValue[];
}

export function vaultPath(): string {
  return process.env.AGENTBOX_VAULT ?? join(agentboxHome(), "vault.json");
}

export function vaultAuditPath(): string {
  return process.env.AGENTBOX_VAULT_AUDIT ?? join(agentboxHome(), "vault-audit.jsonl");
}

/**
 * Who asks: the agent, and the person it runs for by roster id (`principalId`, INV-3375). Only the roster id: a grant or
 * key saved under a sign-in is not matched through whoever holds that sign-in now, which may be somebody else (INV-3378).
 */
export interface VaultCaller { agentId: string; principalId?: string }

/** Whether a grant covers this caller right now. Exported for the coverage check before a run (credential-coverage.ts), which must agree with `resolve`. */
export function grantCovers(
  grant: Grant,
  caller: VaultCaller,
  now: number,
  where: SecretUse = "host"
): boolean {
  // A sandbox command is covered only by a grant the person opened to the sandbox (INV-2496).
  if (where === "sandbox" && grant.sandbox !== true) return false;
  if (grant.expiresAt !== undefined) {
    if (typeof grant.expiresAt !== "string") return false;
    const expiry = Date.parse(grant.expiresAt);
    // An unreadable expiry is treated as expired: a credential that cannot prove it is
    // still live should not be handed out on the strength of a typo.
    if (Number.isNaN(expiry) || now >= expiry) return false;
  }
  if (grant.holder === "*") return true;
  if (grant.holder === `agent:${caller.agentId}`) return true;
  if (caller.principalId !== undefined && grant.holder === `principal:${caller.principalId}`) {
    return true;
  }
  // A `box:<id>` holder is matched by nobody here (INV-2808): it marks the sandbox a connector's key
  // belongs to, and that connector reads it. A personal installation's own-box grants were moved to `*`
  // once at start (vault-box-grants.ts); an organisation's stay as they are.
  return false;
}

/** A member's own key is read only by that member, by roster id. */
const ownKey = (id: string, caller: VaultCaller) => matchesMember(id, caller.principalId);

export class Vault {
  private secrets: Secret[] = [];
  /** The file was there and could not be read on the last load (INV-2808, INV-2810): migrations must not act on this start. */
  unreadable = false;
  private retired: RetiredValue[] = [];
  /** A listener's failure is its own: it is logged, and the write has happened and stays happened. */
  private readonly changed = new Notifier<void>(error => console.error(`[vault] a change listener failed: ${error instanceof Error ? error.message : String(error)}`));

  /** Called after every write (INV-1666): a credential that lands may let waiting work start. */
  onChange(listener: () => void): void {
    this.changed.on(listener);
  }

  constructor(
    private readonly path: string = vaultPath(),
    private readonly auditPath: string = vaultAuditPath()
  ) {
    this.reload();
  }

  reload(): void {
    this.secrets = [];
    this.retired = [];
    this.unreadable = false;
    if (!existsSync(this.path)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as VaultFile;
      this.retired = (Array.isArray(parsed.retired) ? parsed.retired : [])
        .filter((r): r is RetiredValue => typeof r?.id === "string" && typeof r?.value === "string" && typeof r?.until === "string");
      for (const raw of parsed.secrets ?? []) {
        if (typeof raw?.id !== "string" || typeof raw?.value !== "string") continue;
        this.secrets.push({
          id: raw.id,
          description: typeof raw.description === "string" ? raw.description : "",
          value: raw.value,
          grants: Array.isArray(raw.grants)
            ? raw.grants
                // Omit only the malformed grant. Dropping its expiry would make it permanent.
                .filter((g): g is Grant => typeof g?.holder === "string" && (g.expiresAt === undefined || typeof g.expiresAt === "string"))
                .map(g => ({
                  holder: g.holder,
                  ...(typeof g.expiresAt === "string" ? { expiresAt: g.expiresAt } : {}),
                  ...(g.sandbox === true ? { sandbox: true as const } : {}),
                }))
            : [],
          ...(Array.isArray(raw.domains) ? { domains: raw.domains.filter((d: unknown): d is string => typeof d === "string" && d !== "") } : {}),
          ...(typeof raw.username === "string" && raw.username !== "" ? { username: raw.username } : {}),
          ...(raw.kind === "git" ? { kind: "git" as const } : {}),
          ...(oauthOfRaw(raw.oauth) !== undefined ? { oauth: oauthOfRaw(raw.oauth)! } : {}),
        });
      }
    } catch {
      // A broken file is an empty vault, not a broken server: every resolve then
      // refuses, which is the safe direction for a credential store.
      this.unreadable = true;
    }
  }

  /** Whether the last read found a vault file it could not read: what is held is then not what is stored, and no migration may count itself done (INV-2808). */
  loadFailed(): boolean {
    return this.unreadable;
  }

  /**
   * Every live value by id, for the memory guard's exact comparison (INV-1333): compared against
   * what is about to be remembered, never printed, never stored. The one other read path besides
   * `resolve`, and it hands out no value to a caller that names one — only the whole map to a
   * guard that discards it.
   */
  heldValues(): ReadonlyMap<string, string> {
    return new Map(this.secrets.map(secret => [secret.id, secret.value]));
  }

  /** Every secret, without its value. */
  list(): SecretView[] {
    return this.secrets.map(secret => ({
      id: secret.id,
      description: secret.description,
      grants: secret.grants.map(grant => ({ ...grant })),
      ...(secret.domains !== undefined ? { domains: [...secret.domains] } : {}),
      ...(secret.kind !== undefined ? { kind: secret.kind } : {}),
      ...(secret.oauth !== undefined
        ? {
            oauth: {
              provider: secret.oauth.provider,
              kind: secret.oauth.kind,
              ...(secret.oauth.expiresAt !== undefined ? { expiresAt: secret.oauth.expiresAt } : {}),
              ...(secret.oauth.scopes !== undefined ? { scopes: [...secret.oauth.scopes] } : {}),
              ...(secret.oauth.refreshToken !== undefined || secret.oauth.kind === "client_credentials" ? { refreshable: true as const } : {}),
            },
          }
        : {}),
    }));
  }

  /**
   * The OAuth record behind a secret, refresh token and all. For the gate that mints the
   * next token, and nobody else: it is not a view and must not reach a route.
   */
  oauthOf(id: string): OAuthMeta | undefined {
    const meta = this.secrets.find(secret => secret.id === id)?.oauth;
    return meta === undefined ? undefined : { ...meta, ...(meta.scopes !== undefined ? { scopes: [...meta.scopes] } : {}) };
  }

  /** The stored address of a name for this person, by roster id. */
  commandId(name: string, principal?: string): string {
    return commandId(this.secrets, name, principal);
  }

  /**
   * Whether a live grant covers this caller, without resolving and without an audit
   * line — for deciding what to offer, not for handing anything out.
   */
  covers(id: string, caller: VaultCaller & { scopeGrants?: boolean }, now: Date = new Date(), where: SecretUse = "host"): boolean {
    const secret = this.secrets.find(s => s.id === id);
    // A box's bundle or scope grants a secret to commands on this computer, never to a sandbox: that is the person's choice per secret.
    return secret !== undefined && ownKey(id, caller) &&
      ((where === "host" && !internalName(id) && caller.scopeGrants === true) || secret.grants.some(grant => grantCovers(grant, caller, now.getTime(), where)));
  }

  /** The hosts a secret may be filled into, or an empty list when none were named. */
  domainsOf(id: string): string[] {
    return [...(this.secrets.find(secret => secret.id === id)?.domains ?? [])];
  }

  /** What kind of credential a secret is, when its entry says: `git` is delivered to git, not to a command's environment. */
  kindOf(id: string): Secret["kind"] {
    return this.secrets.find(secret => secret.id === id)?.kind;
  }

  /** The account name saved with a website login (INV-2792), under the same grants and the same audit line as its password. */
  usernameOf(id: string, caller: Parameters<Vault["resolve"]>[1], now: Date = new Date()): string | undefined {
    return this.resolve(id, caller, now) === undefined ? undefined : this.secrets.find(s => s.id === id)?.username;
  }

  /**
   * The website logins this caller may fill, by the name it asks for and the sites each is for: what an agent is told when
   * it names one that is not there. `scopeGrants` answers for each name on its own: a box's grant of one says nothing of
   * the next. Never a value.
   */
  loginsFor(caller: VaultCaller, scopeGrants: (id: string) => boolean, now: Date = new Date()): { name: string; domains: string[] }[] {
    return this.secrets.filter(secret => (secret.domains?.length ?? 0) > 0 && this.covers(secret.id, { ...caller, scopeGrants: scopeGrants(secret.id) }, now))
      .map(secret => ({ name: commandName(secret.id), domains: [...secret.domains!] }));
  }

  /**
   * Creates or updates a secret. A missing `value` keeps the existing one — so an
   * operator editing a description or grants does not have to re-paste the secret,
   * and the UI never has to hold a value it was never shown.
   */
  setSecret(input: { id: string; description?: string; value?: string; username?: string; grants?: Grant[]; domains?: string[]; kind?: "git" | null; oauth?: OAuthMeta }): void {
    const id = input.id.trim();
    if (id === "") return;
    const existing = this.secrets.find(secret => secret.id === id);
    if (existing === undefined && (input.value ?? "") === "") {
      // A new secret with no value is nothing to store.
      return;
    }
    const nextUsername = input.username !== undefined ? input.username : existing?.username;
    const secret: Secret = {
      id,
      description: input.description ?? existing?.description ?? "",
      value: input.value !== undefined && input.value !== "" ? input.value : existing?.value ?? "",
      grants: input.grants ?? existing?.grants ?? [],
      ...(nextUsername !== undefined && nextUsername !== "" ? { username: nextUsername } : {}),
      ...((input.domains ?? existing?.domains) !== undefined && (input.domains ?? existing?.domains)!.length > 0
        ? { domains: [...(input.domains ?? existing?.domains)!] }
        : {}),
      ...((input.oauth ?? existing?.oauth) !== undefined ? { oauth: { ...(input.oauth ?? existing?.oauth)! } } : {}),
      // null clears the kind; undefined keeps what was there.
      ...((input.kind === undefined ? existing?.kind : input.kind ?? undefined) !== undefined ? { kind: "git" as const } : {}),
    };
    if (existing !== undefined) this.retire(existing, secret);
    this.secrets = [...this.secrets.filter(s => s.id !== id), secret];
    this.persist();
  }

  removeSecret(id: string): void {
    const existing = this.secrets.find(secret => secret.id === id);
    if (existing !== undefined) this.retire(existing);
    this.secrets = this.secrets.filter(secret => secret.id !== id);
    this.persist();
  }

  /**
   * Every value redaction must hide, named by secret id: live values, OAuth refresh tokens
   * and client secrets (credentials themselves), and recently retired values. For the
   * redactor only (secret-redaction.ts); like `resolve` it hands values out, unlike it no
   * agent is the caller, so there is nothing to audit.
   */
  redactionEntries(now: Date = new Date()): { name: string; value: string }[] {
    const live = this.secrets.flatMap(secret => [
      { name: secret.id, value: secret.value },
      ...(secret.oauth?.refreshToken !== undefined ? [{ name: `${secret.id}.refresh`, value: secret.oauth.refreshToken }] : []),
      ...(secret.oauth?.clientSecret !== undefined ? [{ name: `${secret.id}.client`, value: secret.oauth.clientSecret }] : []),
    ]);
    const retired = this.retired
      .filter(entry => Date.parse(entry.until) > now.getTime())
      .map(entry => ({ name: entry.id, value: entry.value }));
    return [...live, ...retired];
  }

  /** Keeps the values a replaced or deleted secret held, for redaction only. */
  private retire(old: Secret, next?: Secret, now: Date = new Date()): void {
    const until = new Date(now.getTime() + RETIRED_KEEP_MS).toISOString();
    const values = [
      old.value,
      ...(old.oauth?.refreshToken !== undefined ? [old.oauth.refreshToken] : []),
      ...(old.oauth?.clientSecret !== undefined ? [old.oauth.clientSecret] : []),
    ];
    const kept = new Set(next === undefined ? [] : [next.value, next.oauth?.refreshToken, next.oauth?.clientSecret]);
    for (const value of values) {
      if (value === "" || kept.has(value)) continue;
      this.retired = [...this.retired.filter(entry => entry.value !== value), { id: old.id, value, until }];
    }
  }

  /**
   * The value of a secret, if a live grant covers this caller — and an audit line
   * either way. Undefined means "not allowed or no such secret", said the same way so
   * a caller cannot tell a missing secret from a refused one by timing or message.
   */
  resolve(
    id: string,
    caller: {
      agentId: string;
      agentName?: string;
      principalId?: string;
      /** True when the caller's scope grants this secret — decided by the ScopeStore. */
      scopeGrants?: boolean;
      /** Where it is used (INV-2496); a sandbox command needs a grant the person opened to the sandbox. */
      where?: SecretUse;
      /** The command it is for, of which the audit keeps the first words only. */
      command?: string;
    },
    now: Date = new Date()
  ): string | undefined {
    const secret = this.secrets.find(s => s.id === id);
    const where = caller.where ?? "host";
    const allowed = secret !== undefined && this.covers(id, caller, now, where);
    this.audit({
      at: now.toISOString(),
      secretId: id,
      agentId: caller.agentId,
      ...(caller.agentName !== undefined ? { agentName: caller.agentName } : {}),
      ...(caller.principalId !== undefined ? { principalId: caller.principalId } : {}),
      ...(caller.scopeGrants === true && where === "host" ? { via: "scope" } : {}),
      ...(caller.where !== undefined ? { where } : {}),
      ...(caller.command !== undefined ? { command: firstWords(caller.command) } : {}),
      allowed,
      known: secret !== undefined,
    });
    return allowed ? secret!.value : undefined;
  }

  /**
   * The last allowed use of each secret, read off the end of the audit log (INV-2496): who, where and when, for the
   * Secrets list. Never a value: the log holds none.
   */
  lastUses(tailBytes = 256 * 1024): Record<string, { agentId: string; agentName?: string; where: SecretUse; at: string }> {
    const out: Record<string, { agentId: string; agentName?: string; where: SecretUse; at: string }> = {};
    let text = "";
    try {
      const all = controlText(this.auditPath) ?? readFileSync(this.auditPath, "utf8");
      text = all.length > tailBytes ? all.slice(all.length - tailBytes) : all;
    } catch {
      return out;
    }
    for (const line of text.split("\n")) {
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (entry.allowed !== true || typeof entry.secretId !== "string" || typeof entry.agentId !== "string" || typeof entry.at !== "string") continue;
        out[entry.secretId] = { agentId: entry.agentId, ...(typeof entry.agentName === "string" ? { agentName: entry.agentName } : {}), where: entry.where === "sandbox" ? "sandbox" : "host", at: entry.at };
      } catch {
        // A cut first line, or a line from another writer: skipped.
      }
    }
    return out;
  }

  private persist(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.${process.pid}.tmp`;
    const now = Date.now();
    this.retired = this.retired.filter(entry => Date.parse(entry.until) > now);
    const file: VaultFile = { secrets: this.secrets, ...(this.retired.length > 0 ? { retired: this.retired } : {}) };
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(temp, this.path);
    chmodSync(this.path, 0o600);
    this.changed.notify();
  }

  private audit(entry: Record<string, unknown>): void {
    try {
      mkdirSync(dirname(this.auditPath), { recursive: true });
      if (appendOrg(this.auditPath, JSON.stringify(entry))) return;
      appendFileSync(this.auditPath, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
      chmodSync(this.auditPath, 0o600);
    } catch {
      // An unwritable audit log must not stop a credential from being used or refused —
      // the decision is what matters and it has already been made. It is the one place
      // silence is accepted, matching the policy log's own last resort.
    }
  }
}
