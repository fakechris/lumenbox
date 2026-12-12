/**
 * Where the help webhook goes (INV-3000): one address for the organisation, and an address of its
 * own for an agent whose events go elsewhere. Each has its own signing secret.
 *
 * Held like the inbound webhook secrets (webhooks.ts): one small file the host alone reads, written
 * 0600, never in a box and never in the vault an agent can be granted from. The secret leaves this
 * file twice only — as the HMAC over a request, and once to the Admin who set or rotated it. A
 * rotation replaces the secret at once: the next request is signed with the new one, and a receiver
 * holding the old one fails it, which is what a rotation after a leak is for.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ORG_SCOPE = "org";

export interface NotifyTarget {
  /** `org`, or the id of the agent this address is for. */
  scope: string;
  url: string;
  secret: string;
  createdAt: string;
  rotatedAt?: string;
}

/** What an Admin sees of a target: never the secret. */
export type NotifyTargetView = Omit<NotifyTarget, "secret">;

export function notifyTargetsPath(home: string): string {
  return join(home, "notify-webhook.json");
}

/** Why this address cannot be a target, or undefined. HTTPS only; a credential or a fragment in it would travel where it should not. */
export function badTargetUrl(raw: string): string | undefined {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return "not a URL"; }
  if (url.protocol !== "https:") return "the address must start with https://";
  if (url.username !== "" || url.password !== "") return "the address must not carry a user name or password";
  if (url.hash !== "") return "the address must not carry a #fragment";
  return undefined;
}

export class NotifyTargets {
  constructor(private readonly path: string, private readonly now: () => Date = () => new Date()) {}

  private read(): NotifyTarget[] {
    if (!existsSync(this.path)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { targets?: NotifyTarget[] };
      return Array.isArray(parsed.targets) ? parsed.targets.filter(target => typeof target.url === "string" && typeof target.secret === "string") : [];
    } catch {
      return [];
    }
  }

  private write(targets: NotifyTarget[]): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ targets }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.path);
  }

  /** The agent's own target when it has one, else the organisation's. */
  targetFor(agent: string | undefined): NotifyTarget | undefined {
    const targets = this.read();
    return (agent !== undefined ? targets.find(target => target.scope === agent) : undefined) ?? targets.find(target => target.scope === ORG_SCOPE);
  }

  byScope(scope: string): NotifyTarget | undefined {
    return this.read().find(target => target.scope === scope);
  }

  list(): NotifyTargetView[] {
    return this.read().map(({ secret: _secret, ...view }) => view);
  }

  /** Sets the address; a new target gets a secret, returned this once. An existing one keeps its secret. */
  set(scope: string, url: string): { ok: true; secret?: string } | { ok: false; reason: string } {
    const bad = badTargetUrl(url);
    if (bad !== undefined) return { ok: false, reason: bad };
    const targets = this.read();
    const existing = targets.find(target => target.scope === scope);
    if (existing !== undefined) {
      existing.url = url.trim();
      this.write(targets);
      return { ok: true };
    }
    const secret = newSecret();
    this.write([...targets, { scope, url: url.trim(), secret, createdAt: this.now().toISOString() }]);
    return { ok: true, secret };
  }

  /** A new secret for the target, returned this once; the old one stops verifying with the next request. */
  rotate(scope: string): string | undefined {
    const targets = this.read();
    const target = targets.find(candidate => candidate.scope === scope);
    if (target === undefined) return undefined;
    target.secret = newSecret();
    target.rotatedAt = this.now().toISOString();
    this.write(targets);
    return target.secret;
  }

  remove(scope: string): boolean {
    const targets = this.read();
    const kept = targets.filter(target => target.scope !== scope);
    if (kept.length === targets.length) return false;
    this.write(kept);
    return true;
  }
}

const newSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;
