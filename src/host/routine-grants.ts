import { controlText, appendOrg } from "./org-db.ts";
/**
 * Host-side hash-bound outbound authorization for routines (INV-2961).
 *
 * `SKILL.md` lives inside the box work volume where an agent can edit it, so prose or frontmatter
 * inside the box can only *declare* intended outbound actions — never grant them. A grant exists
 * only as a human-approved proof stored on the host ledger (`routine-grants.jsonl`) and bound to
 * the SHA-256 content hash of every file in the routine's folder plus its check script
 * (routine-outbound.ts). Editing any byte of them changes the hash and invalidates the grant
 * automatically. Only a signed-in person approves one, and it covers one agent's routine (INV-2972).
 */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";
import { appendLineDurably, type LedgerKind } from "./jsonl.ts";

export const LEDGER_KIND: LedgerKind = "record";

export const ROUTINE_OUTBOUND_ACTIONS = [
  "send_message",
  "send_alert",
  "post_update",
  "deliver_report",
] as const;

export type RoutineOutboundAction = (typeof ROUTINE_OUTBOUND_ACTIONS)[number];

const ACTION_SET: ReadonlySet<string> = new Set(ROUTINE_OUTBOUND_ACTIONS);
const WILDCARD_TOKENS: ReadonlySet<string> = new Set(["*", "all", "any", "everyone", "broadcast"]);
const CHANNEL_PATTERN = /^[a-z][a-z0-9._-]{0,39}$/;
const TARGET_PATTERN = /^[^\s,;]+$/;

export interface RoutineOutboundDeclaration {
  /** Structured outbound action kind (never free-form prose). */
  action: RoutineOutboundAction;
  /** Destination channel family (e.g. `dingtalk`, `feishu`, `telegram`, `slack`, `email`, `webhook`). */
  channel: string;
  /** Exact channel destination identifier (chatKey, group id, recipient, or endpoint). Never a wildcard. */
  target: string;
}

export interface RoutineGrantProof {
  id: string;
  slug: string;
  agentId: string;
  contentHash: string;
  grants: readonly RoutineOutboundDeclaration[];
  by: string;
  approvedAt: string;
}

export type RoutineGrantVerdict =
  | { allowed: true; proof: RoutineGrantProof; grant: RoutineOutboundDeclaration }
  | {
      allowed: false;
      reason: "no_grant" | "hash_mismatch" | "target_not_declared";
      message: string;
      expectedHash?: string;
      actualHash?: string;
    }
  /** The grant records could not be read in full: nobody knows what was granted, which is not "nobody granted it". */
  | { allowed: false; reason: "unreadable"; message: string };

type RoutineGrantEvent =
  | {
      at: string;
      kind: "routine-grant-approved";
      id: string;
      slug: string;
      agentId: string;
      contentHash: string;
      grants: RoutineOutboundDeclaration[];
      by: string;
    }
  | {
      at: string;
      kind: "routine-grant-revoked";
      slug: string;
      agentId: string;
      by: string;
      reason?: string;
    };

function declarationKey(d: RoutineOutboundDeclaration): string {
  return `${d.action}\0${d.channel}\0${d.target}`;
}

function validateDeclaration(entry: RoutineOutboundDeclaration): string | undefined {
  const action = entry.action.trim().toLowerCase();
  if (!ACTION_SET.has(action)) {
    return `unsupported outbound action "${entry.action}" (expected one of: ${ROUTINE_OUTBOUND_ACTIONS.join(", ")})`;
  }
  const channel = entry.channel.trim().toLowerCase();
  if (!channel || WILDCARD_TOKENS.has(channel) || !CHANNEL_PATTERN.test(channel)) {
    return `invalid outbound channel "${entry.channel}" (must be an exact channel name, never a wildcard)`;
  }
  const target = entry.target.trim();
  if (!target || WILDCARD_TOKENS.has(target.toLowerCase()) || target.includes("*") || !TARGET_PATTERN.test(target)) {
    return `invalid outbound target "${entry.target}" (must be an exact target identifier, never a wildcard or prose)`;
  }
  return undefined;
}

function canonicalizeDeclarations(entries: readonly RoutineOutboundDeclaration[]): RoutineOutboundDeclaration[] {
  const seen = new Map<string, RoutineOutboundDeclaration>();
  for (const raw of entries) {
    const item: RoutineOutboundDeclaration = {
      action: raw.action.trim().toLowerCase() as RoutineOutboundAction,
      channel: raw.channel.trim().toLowerCase(),
      target: raw.target.trim(),
    };
    const problem = validateDeclaration(item);
    if (problem !== undefined) throw new Error(problem);
    seen.set(declarationKey(item), item);
  }
  return [...seen.values()].sort((a, b) => declarationKey(a).localeCompare(declarationKey(b)));
}

/**
 * Parses `outbound:` frontmatter into structured `<action>:<channel>:<target>` declarations.
 * Rejects prose, wildcards, and unknown action types so free-form text can never stand in for a grant.
 */
export function routineOutboundFrom(
  slug: string,
  raw: string | undefined
): { outbound?: readonly RoutineOutboundDeclaration[] } | { problem: string } {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return {};
  const unwrapped = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1).trim() : trimmed;
  if (unwrapped === "") return {};

  const parts = unwrapped.split(/[;,]+/).map(part => part.trim()).filter(Boolean);
  const parsed: RoutineOutboundDeclaration[] = [];
  for (const part of parts) {
    if (/\s/.test(part)) {
      return {
        problem: `${slug}: outbound entry "${part}" must be structured as <action>:<channel>:<target> without spaces (prose is not accepted).`,
      };
    }
    const first = part.indexOf(":");
    const second = first > 0 ? part.indexOf(":", first + 1) : -1;
    if (first <= 0 || second <= first + 1 || second >= part.length - 1) {
      return {
        problem: `${slug}: outbound entry "${part}" must have the form <action>:<channel>:<target>.`,
      };
    }
    const candidate: RoutineOutboundDeclaration = {
      action: part.slice(0, first).toLowerCase() as RoutineOutboundAction,
      channel: part.slice(first + 1, second).toLowerCase(),
      target: part.slice(second + 1),
    };
    const problem = validateDeclaration(candidate);
    if (problem !== undefined) return { problem: `${slug}: ${problem}.` };
    parsed.push(candidate);
  }

  return { outbound: canonicalizeDeclarations(parsed) };
}

/**
 * Computes a deterministic SHA-256 digest covering `SKILL.md` and every associated script/asset
 * belonging to a routine. Changing any byte of any file changes the hash.
 */
export function routineContentHash(files: Readonly<Record<string, string | Uint8Array>>): string {
  const hash = createHash("sha256");
  const names = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of names) {
    const normalized = name.replace(/\\/g, "/");
    const raw = files[name]!;
    const buf = typeof raw === "string" ? Buffer.from(raw, "utf8") : Buffer.from(raw);
    hash.update(normalized, "utf8");
    hash.update("\0");
    hash.update(String(buf.byteLength), "utf8");
    hash.update("\0");
    hash.update(buf);
    hash.update("\n");
  }
  return hash.digest("hex");
}

function ledgerScopeKey(slug: string, agentId: string): string {
  return `${agentId}\0${slug}`;
}

/**
 * Whether `by` names a person the page or a phone authenticated, in the form the consent record
 * uses for a signed-in person (`user:<id>`, excluding installation credentials; see
 * web/auth.ts deciderOf). A name typed into a request — "chris" — is not one (INV-2972).
 */
export function isSignedInPerson(by: string): boolean {
  return /^user:\S+$/.test(by);
}

/** Only coalesce a person's approvals for the same agent and exact version. */
export function approveRoutineRoute(ledger: Pick<RoutineGrantLedger, "activeProof" | "approve">, agentId: string,
  route: { slug: string; contentHash: string; declaration: RoutineOutboundDeclaration }, by: string): RoutineGrantProof {
  const { slug, contentHash, declaration } = route;
  const current = ledger.activeProof(slug, agentId);
  const grants = current?.contentHash === contentHash ? [...current.grants, declaration] : [declaration];
  return ledger.approve({ slug, agentId, contentHash, grants, by });
}

export interface RoutineOutboundCheck {
  slug: string;
  agentId?: string;
  contentHash: string;
  action: RoutineOutboundAction;
  channel: string;
  target: string;
}

/** Verifies a routine outbound call against an optional host ledger, failing closed when absent. */
export function verifyRoutineOutbound(
  ledger: RoutineGrantLedger | undefined,
  check: RoutineOutboundCheck
): RoutineGrantVerdict {
  if (ledger === undefined) {
    return {
      allowed: false,
      reason: "no_grant",
      message: `Routine "${check.slug}" has not been approved by a person for outbound actions.`,
    };
  }
  return ledger.verify(check);
}

export interface RoutineGrantLedgerOptions {
  path?: string;
  now?: () => Date;
  log?: (line: string) => void;
}

/**
 * Append-only host ledger of human-approved routine outbound grants (`routine-grants.jsonl`).
 * Stored on the host (never inside the writable box) and replayed on startup.
 */
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

/**
 * One ledger line as replay takes it. Three kinds of line are not applied, and only the last makes the ledger unreadable:
 *   - a known older format, skipped on purpose: an approval or revocation with no `agentId` (from before a grant named the
 *     agent whose routine it is, INV-2972) — its scope no longer exists, so it neither grants nor revokes anything now;
 *   - a record the rules refuse: an approval not by a signed-in person (`user:<id>`), never honoured;
 *   - a record in the current format that fails its own shape (`corrupt`): what it granted or revoked is unknown.
 */
function replayed(event: Partial<RoutineGrantEvent>): RoutineGrantProof | { revoked: string } | "skipped" | "corrupt" {
  if (event.kind === "routine-grant-approved") {
    if (!("agentId" in event)) return "skipped"; // the older, unscoped format
    if (!nonEmpty(event.id) || !nonEmpty(event.slug) || !nonEmpty(event.contentHash) || typeof event.by !== "string" ||
        !Array.isArray(event.grants) || !nonEmpty(event.agentId) || (event.at !== undefined && typeof event.at !== "string")) return "corrupt";
    if (!isSignedInPerson(event.by)) return "skipped"; // refused by rule, as when it was written
    let grants: RoutineOutboundDeclaration[];
    try {
      grants = canonicalizeDeclarations(event.grants as RoutineOutboundDeclaration[]);
    } catch {
      return "corrupt";
    }
    if (grants.length === 0) return "corrupt";
    return { id: event.id, slug: event.slug, agentId: event.agentId, contentHash: event.contentHash.toLowerCase(), grants, by: event.by, approvedAt: event.at ?? "" };
  }
  if (event.kind === "routine-grant-revoked") {
    if (!("agentId" in event)) return "skipped"; // the older, unscoped format: it revoked a scope no grant has now
    if (!nonEmpty(event.slug) || !nonEmpty(event.agentId) || typeof event.by !== "string" ||
        (event.at !== undefined && typeof event.at !== "string") || (event.reason !== undefined && typeof event.reason !== "string")) return "corrupt";
    return { revoked: ledgerScopeKey(event.slug, event.agentId) };
  }
  return "corrupt";
}

export class RoutineGrantLedger {
  readonly path: string;
  private readonly now: () => Date;
  private readonly log: (line: string) => void;
  private readonly active = new Map<string, RoutineGrantProof>();
  /** Why the file could not be read in full (unreadable, or a record that does not parse); every check then fails as unverifiable. */
  private unreadable: string | undefined;

  constructor(options: RoutineGrantLedgerOptions = {}) {
    this.path = options.path ?? join(agentboxHome(), "routine-grants.jsonl");
    this.now = options.now ?? (() => new Date());
    this.log = options.log ?? (() => {});
    this.replay();
  }

  approve(input: {
    slug: string;
    agentId: string;
    contentHash: string;
    grants: readonly RoutineOutboundDeclaration[];
    by: string;
  }): RoutineGrantProof {
    // Approving over records nobody can read would replace grants it cannot see, and still allow nothing (INV-3117).
    if (this.unreadable !== undefined) throw new Error(`The outbound grant records cannot be verified: ${this.unreadable}.`);
    const slug = input.slug.trim();
    if (!slug) throw new Error("Routine slug is required.");
    if (!isSignedInPerson(input.by)) {
      throw new Error(`Routine outbound grants must be approved by a signed-in person, not "${input.by}".`);
    }
    // Scoped to one agent's routine: a grant without one would cover any agent's copy of the folder (INV-2972).
    if (typeof input.agentId !== "string" || input.agentId === "") throw new Error("A routine grant names the agent whose routine it is.");
    const contentHash = input.contentHash.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(contentHash)) {
      throw new Error("Routine grant contentHash must be a 64-character SHA-256 hex digest.");
    }
    if (input.grants.length === 0) {
      throw new Error("At least one structured outbound declaration is required for approval.");
    }
    const grants = canonicalizeDeclarations(input.grants);
    const id = `rg-${randomUUID().slice(0, 8)}`;
    const at = this.now().toISOString();
    const event: RoutineGrantEvent = {
      at,
      kind: "routine-grant-approved",
      id,
      slug,
      agentId: input.agentId,
      contentHash,
      grants,
      by: input.by,
    };
    this.append(event);
    const proof: RoutineGrantProof = {
      id,
      slug,
      agentId: input.agentId,
      contentHash,
      grants,
      by: event.by,
      approvedAt: at,
    };
    this.active.set(ledgerScopeKey(slug, input.agentId), proof);
    return proof;
  }

  revoke(slug: string, by: string, reason: string | undefined, agentId: string): boolean {
    const key = ledgerScopeKey(slug, agentId);
    if (!this.active.has(key)) return false;
    this.append({
      at: this.now().toISOString(),
      kind: "routine-grant-revoked",
      slug,
      agentId,
      by: by.trim() || "person",
      ...(reason !== undefined && reason !== "" ? { reason } : {}),
    });
    this.active.delete(key);
    return true;
  }

  /** Why the records cannot be verified, for whoever looks into it; undefined when they can. While it is set, no read below answers with a grant (INV-3117). */
  unverifiable(): string | undefined {
    return this.unreadable;
  }

  /** The grant for this agent's routine; never another agent's of the same name (INV-2972), and none while the records cannot be verified. */
  activeProof(slug: string, agentId: string | undefined): RoutineGrantProof | undefined {
    return this.unreadable !== undefined || agentId === undefined || agentId === "" ? undefined : this.active.get(ledgerScopeKey(slug, agentId));
  }

  /** The grants in force: none while the records cannot be verified, as `verify` answers. */
  list(): RoutineGrantProof[] {
    return this.unreadable !== undefined ? [] : [...this.active.values()];
  }

  verify(check: {
    slug: string;
    agentId?: string;
    contentHash: string;
    action: RoutineOutboundAction;
    channel: string;
    target: string;
  }): RoutineGrantVerdict {
    if (this.unreadable !== undefined) {
      return { allowed: false, reason: "unreadable", message: `The outbound grant records cannot be verified: ${this.unreadable}.` };
    }
    const proof = this.activeProof(check.slug, check.agentId);
    if (proof === undefined) {
      return {
        allowed: false,
        reason: "no_grant",
        message:
          `Routine "${check.slug}" has not been approved by a person for outbound actions. ` +
          `Recommend this send instead of performing it until a person approves its structured outbound declaration.`,
      };
    }
    const actualHash = check.contentHash.trim().toLowerCase();
    if (proof.contentHash !== actualHash) {
      return {
        allowed: false,
        reason: "hash_mismatch",
        expectedHash: proof.contentHash,
        actualHash,
        message:
          `Routine "${check.slug}" changed since approval (expected hash ${proof.contentHash.slice(0, 12)}, ` +
          `got ${actualHash.slice(0, 12)}). Its previous outbound grant is no longer valid; a person must re-approve the current version.`,
      };
    }
    const want: RoutineOutboundDeclaration = {
      action: check.action.trim().toLowerCase() as RoutineOutboundAction,
      channel: check.channel.trim().toLowerCase(),
      target: check.target.trim(),
    };
    const match = proof.grants.find(
      grant => grant.action === want.action && grant.channel === want.channel && grant.target === want.target
    );
    if (match === undefined) {
      return {
        allowed: false,
        reason: "target_not_declared",
        message:
          `Outbound action ${want.action}:${want.channel}:${want.target} is not covered by the approved ` +
          `structured declarations for routine "${check.slug}". Recommend this send instead of performing it.`,
      };
    }
    return { allowed: true, proof, grant: match };
  }

  private append(event: RoutineGrantEvent): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      if (!appendOrg(this.path, JSON.stringify(event))) appendLineDurably(this.path, JSON.stringify(event));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`routine-grants: cannot write ${this.path} (${detail})`);
    }
  }

  private replay(): void {
    const stored = controlText(this.path);
    if (stored === undefined && !existsSync(this.path)) return;
    let raw = "";
    try {
      raw = (stored ?? readFileSync(this.path, "utf8"));
    } catch (error) {
      this.unreadable = `${this.path} could not be read (${error instanceof Error ? error.message : String(error)})`;
      this.log(`routine-grants: ${this.unreadable}`);
      return;
    }
    for (const [index, line] of raw.split("\n").entries()) {
      if (line.trim() === "") continue;
      let event: Partial<RoutineGrantEvent>;
      try {
        event = JSON.parse(line) as Partial<RoutineGrantEvent>;
        if (typeof event !== "object" || event === null) throw new Error("not a record");
      } catch {
        // A record that does not parse may be a grant or a revocation: what is granted is unknown from here on.
        this.unreadable ??= `line ${index + 1} of ${this.path} is not a readable record`;
        this.log(`routine-grants: ${this.unreadable}`);
        continue;
      }
      const record = replayed(event);
      if (record === "skipped") continue;
      if (record === "corrupt") {
        // A record in the current format that fails its own shape may be a revocation: skipping it could revive a grant.
        this.unreadable ??= `line ${index + 1} of ${this.path} is not a valid grant record`;
        this.log(`routine-grants: ${this.unreadable}`);
        continue;
      }
      if ("revoked" in record) this.active.delete(record.revoked);
      else this.active.set(ledgerScopeKey(record.slug, record.agentId), record);
    }
  }
}
