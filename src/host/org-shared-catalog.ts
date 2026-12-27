/**
 * Organisation Dual-Track Shared MCP & Skills Catalog (INV-2783).
 *
 * Dual categories: `mcp` | `skill`
 * Dual tracks:
 *   - `required` (组织标配): withdrawn (INV-2811). Nothing ever distributed it or filled its members' secrets, so none is
 *     created any more; an older one reads as a shared item each member enables for themselves.
 *   - `shared` (社内共享库): Opt-in catalog; zero context overhead for members who have not enabled it.
 *
 * Security & persistence invariants:
 *   - `sanitizeSharedSubmission` strips Authorization headers, Cookie headers, secret-like env vars, and
 *     inline tokens, replacing them with declared personal secret slots so personal credentials NEVER enter
 *     the organisation catalog.
 *   - `checkPersistencePaths` (docs/122) rejects volatile paths like `/tmp/`, `/var/tmp/`, `/dev/shm/`
 *     and guides authors to `$LUMENBOX_TOOLS`.
 */

import { catalogStore, readOrg, writeOrg } from "./org-db.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { agentboxHome } from "../config.ts";
import { setAside } from "../snapshot-file.ts";
import { sanitizeArgsSecrets, sanitizeUrlSecrets } from "./custom-connectors.ts";
import { CREDENTIAL_PATTERNS } from "./secret-scan.ts";

export type SharedCatalogKind = "mcp" | "skill";
export type SharedCatalogTrack = "required" | "shared";
export type SharedCatalogStatus = "pending_review" | "published" | "rejected";

export interface SharedCatalogSubmission {
  kind: SharedCatalogKind;
  name: string;
  description?: string;
  version?: string;
  endpointUrl?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  body?: string;
  hasSetupScript?: boolean;
}

export interface SanitizedSubmissionResult {
  sanitized: {
    endpointUrl?: string;
    command?: string;
    args?: string[];
    headers: Record<string, string>;
    env: Record<string, string>;
    body?: string;
    secretSlots: string[];
  };
  strippedSlots: string[];
  redactedCount: number;
}

export interface PersistenceCheckResult {
  ok: boolean;
  issues: string[];
}

export interface SharedCatalogItem {
  id: string;
  kind: SharedCatalogKind;
  track: SharedCatalogTrack;
  status: SharedCatalogStatus;
  name: string;
  description: string;
  version: string;
  authorId: string;
  authorName: string;
  endpointUrl?: string;
  command?: string;
  args?: string[];
  headers: Record<string, string>;
  env: Record<string, string>;
  body?: string;
  secretSlots: string[];
  hasSetupScript: boolean;
  enabledBy: Record<string, { boxId: string; enabledAt: string }>;
  reviewNote?: string;
  createdAt: string;
  updatedAt: string;
}

interface SharedCatalogFile {
  allowDirectMemberShare: boolean;
  items: SharedCatalogItem[];
}

const SECRET_KEY_RE = /(token|secret|key|password|passwd|cookie|authorization|credential)/i;
const VOLATILE_PATH_RE = /(?:^|[\s"'=:])(\/(?:tmp|var\/tmp|dev\/shm)(?:\/[^\s"'`;|&]*)?)/g;

/**
 * Every credential shape a shared item is cleaned of (INV-2811): the vendor and structural shapes the record scanner
 * knows (secret-scan.ts), and the ones it leaves to a key name: a password in a URL (connection strings too), a bearer
 * token in any case, GitLab and fine-grained GitHub tokens. Each is matched afresh for every value: a pattern that keeps
 * its place between calls let the second secret of one submission through.
 */
const SHAPES: readonly RegExp[] = [
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']+:[^\s/@"']+@/gi,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|lin_api_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})/g,
  ...CREDENTIAL_PATTERNS.map(({ pattern }) => pattern),
];
const holdsCredential = (text: string): boolean => SHAPES.some(shape => new RegExp(shape.source, shape.flags.replace("g", "")).test(text));

function slotNameFromKey(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return clean || "PERSONAL_SECRET";
}

/**
 * `text` with every credential in it replaced by a slot; a URL keeps its scheme and host, the password goes. A slot put
 * in is held aside while the next shapes are tried, so no shape reads a slot's own name as a credential.
 */
function scrubText(text: string, slots: Set<string>, counter: { n: number }): string {
  const held: string[] = [];
  const hold = (slot: string) => { held.push(`{{SECRET:${slot}}}`); return ` \uE000${held.length - 1}\uE001 `; };
  const aside = text.replace(/\{\{SECRET:[A-Z0-9_]+\}\}/g, found => { held.push(found); return ` \uE000${held.length - 1}\uE001 `; });
  const clean = SHAPES.reduce((done, shape) => done.replace(shape, found => {
    counter.n++;
    const userinfo = /^([a-z][a-z0-9+.-]*:\/\/)/i.exec(found);
    if (userinfo && found.endsWith("@")) { slots.add("PERSONAL_URL_CREDENTIAL"); return `${userinfo[1]}${hold("PERSONAL_URL_CREDENTIAL")}@`; }
    slots.add("PERSONAL_API_TOKEN");
    return hold("PERSONAL_API_TOKEN");
  }), aside);
  // Held behind spaces, which no credential shape runs across, and given back without them.
  return clean.replace(/ \uE000(\d+)\uE001 /g, (_, at: string) => held[Number(at)]!);
}

/**
 * The connectors' own cleaning, used as it is (INV-2811, INV-2812): it leaves `${SHARED_<where>_<NAME>}` where each credential
 * stood, and a shared item says the same place as a slot each member fills, `{{SECRET:PERSONAL_<NAME>}}`. One reading of
 * what is secret in an address or an argument, so the two never drift apart.
 */
function slotsFor(text: string, slots: Set<string>, counter: { n: number }): string {
  return text.replace(/\$\{SHARED_(?:ARG_|QUERY_|FRAGMENT_)?([A-Z0-9_]+)\}/g, (_, name: string) => {
    const slot = slotNameFromKey(`PERSONAL_${name}`); slots.add(slot); counter.n++; return `{{SECRET:${slot}}}`;
  });
}

/** Arguments as the connectors clean them, then every remaining credential shape, made slots. */
function scrubArgs(args: readonly string[], slots: Set<string>, counter: { n: number }): string[] {
  return sanitizeArgsSecrets(args, "shared").sanitizedArgs.map(arg => scrubText(slotsFor(arg, slots, counter), slots, counter));
}

/** An address as the connectors clean it (user, password, secret parameters and path segments, each in place), made slots. */
function scrubUrl(url: string, slots: Set<string>, counter: { n: number }): string {
  let cleaned: string;
  try { cleaned = sanitizeUrlSecrets(url, "shared").sanitizedUrl; } catch { return scrubText(url, slots, counter); }
  return scrubText(slotsFor(cleaned, slots, counter), slots, counter);
}

/**
 * Strips all personal tokens, cookies, Authorization headers, and secret env vars,
 * replacing them with standard personal secret slot declarations.
 */
export function sanitizeSharedSubmission(input: SharedCatalogSubmission): SanitizedSubmissionResult {
  const slots = new Set<string>();
  const counter = { n: 0 };

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    if (SECRET_KEY_RE.test(k) || holdsCredential(v)) {
      const slot = slotNameFromKey(k);
      slots.add(slot);
      counter.n++;
      headers[k] = `{{SECRET:${slot}}}`;
    } else {
      headers[k] = v;
    }
  }

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.env ?? {})) {
    if (SECRET_KEY_RE.test(k) || holdsCredential(v)) {
      const slot = slotNameFromKey(k);
      slots.add(slot);
      counter.n++;
      env[k] = `{{SECRET:${slot}}}`;
    } else {
      env[k] = v;
    }
  }

  const args = scrubArgs(input.args ?? [], slots, counter);
  const command = input.command ? scrubText(input.command, slots, counter) : undefined;
  const endpointUrl = input.endpointUrl ? scrubUrl(input.endpointUrl, slots, counter) : undefined;
  const body = input.body ? scrubText(input.body, slots, counter) : undefined;

  const slotList = [...slots];
  return {
    sanitized: {
      ...(endpointUrl !== undefined ? { endpointUrl } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(args.length > 0 ? { args } : {}),
      headers,
      env,
      ...(body !== undefined ? { body } : {}),
      secretSlots: slotList,
    },
    strippedSlots: slotList,
    redactedCount: counter.n,
  };
}

/**
 * Checks docs/122 persistence: commands, args, and skill scripts must not depend on volatile
 * directories like `/tmp/` or `/var/tmp/`; persistent tools belong under `$LUMENBOX_TOOLS`.
 */
export function checkPersistencePaths(input: Pick<SharedCatalogSubmission, "command" | "args" | "body">): PersistenceCheckResult {
  const issues: string[] = [];
  const check = (label: string, text?: string) => {
    if (!text) return;
    for (const match of text.matchAll(VOLATILE_PATH_RE)) {
      const found = match[1]!;
      const msg = `${label}: ${found} (use $LUMENBOX_TOOLS instead)`;
      if (!issues.includes(msg)) issues.push(msg);
    }
  };
  check("command", input.command);
  for (const arg of input.args ?? []) check("args", arg);
  check("body", input.body);
  return { ok: issues.length === 0, issues };
}

export function isItemActiveForMember(item: SharedCatalogItem, principalId: string): boolean {
  if (item.status !== "published") return false;
  // An older "required" item was never installed for anyone: it is on for a member who turned it on, like any other.
  return Boolean(item.enabledBy[principalId]);
}

/** A stored item cleaned by today's rules: what it would be had it been submitted now. Cleaning a clean item changes nothing. */
function cleanedItem(item: SharedCatalogItem): SharedCatalogItem {
  const { sanitized } = sanitizeSharedSubmission({ kind: item.kind, name: item.name, endpointUrl: item.endpointUrl, command: item.command,
    args: item.args, headers: item.headers ?? {}, env: item.env ?? {}, body: item.body });
  return {
    ...item, headers: sanitized.headers, env: sanitized.env,
    ...(item.endpointUrl !== undefined ? { endpointUrl: sanitized.endpointUrl } : {}), ...(item.command !== undefined ? { command: sanitized.command } : {}),
    ...(item.args !== undefined ? { args: sanitized.args ?? [] } : {}), ...(item.body !== undefined ? { body: sanitized.body } : {}),
    secretSlots: [...new Set([...(item.secretSlots ?? []), ...sanitized.secretSlots])],
  };
}

export function orgSharedCatalogPath(home: string = agentboxHome()): string {
  return join(home, "org-shared-catalog.json");
}

export class OrgSharedCatalogStore {
  private stale = false;
  private get data(): SharedCatalogFile {
    if (this.stale) this.reload();
    return this.snapshot;
  }
  private snapshot: SharedCatalogFile = { allowDirectMemberShare: false, items: [] };
  private readonly filePath: string;

  constructor(home: string = agentboxHome()) {
    this.filePath = orgSharedCatalogPath(home);
    this.reload();
  }

  reload(): void {
    this.snapshot = { allowDirectMemberShare: false, items: [] };
    this.unreadable = false;
    const db = catalogStore(this.filePath);
    const content = db ? readOrg(this.filePath) : undefined;
    this.stale = false;
    if (content === undefined && (db || !existsSync(this.filePath))) return;
    let raw: Partial<SharedCatalogFile>;
    try { raw = JSON.parse(content ?? readFileSync(this.filePath, "utf8")) as Partial<SharedCatalogFile>; } catch (error) {
      // Not read as an empty catalog that the next save would write over: the file is set aside first (`save`), and said.
      this.unreadable = true;
      console.error(`organisation catalog: ${this.filePath} could not be read (${error instanceof Error ? error.message : String(error)}); it is kept`);
      return;
    }
    const stored: SharedCatalogItem[] = Array.isArray(raw?.items) ? raw.items : [];
    // An item saved before the cleaning knew a shape keeps no credential of it: cleaned as it is read, and written so
    // (INV-2811). One that cannot be cleaned is kept as it was and nothing is written back, so no record is lost to it.
    const failed: string[] = [];
    this.notCleaned.clear();
    const items = stored.map(item => {
      try { return cleanedItem(item); } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        failed.push(`${item?.id ?? "?"}: ${why}`); this.notCleaned.set(item?.id, why);
        return item;
      }
    });
    this.snapshot = { allowDirectMemberShare: raw?.allowDirectMemberShare === true, items };
    if (failed.length > 0) console.error(`organisation catalog: ${failed.length} item(s) could not be cleaned and were left as stored: ${failed.join("; ")}`);
    else if (JSON.stringify(items) !== JSON.stringify(stored)) this.save();
  }
  private unreadable = false;
  /**
   * Items kept as stored because they could not be cleaned, with why (INV-2811). Kept, so nothing is lost; never shown or
   * offered to members as they are, since what they hold was not checked. Known from this load, not stored.
   */
  private readonly notCleaned = new Map<string, string>();
  /** Why an item could not be cleaned, or undefined when it was. */
  cleanFailure(id: string): string | undefined { return this.notCleaned.get(id); }
  private save(next = this.data): void {
    // A lost acknowledgement can mean either outcome. Reconcile before using this policy again.
    try {
      if (catalogStore(this.filePath) && writeOrg(this.filePath, next)) {
        this.snapshot = next;
        return;
      }
    } catch (error) { this.stale = true; throw error; }
    mkdirSync(dirname(this.filePath), { recursive: true });
    if (this.unreadable) { setAside(this.filePath, message => console.error(`organisation catalog: ${message}`)); this.unreadable = false; }
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.filePath);
    this.snapshot = next;
  }

  policy(): { allowDirectMemberShare: boolean } {
    return { allowDirectMemberShare: this.data.allowDirectMemberShare };
  }

  setAllowDirectMemberShare(allow: boolean): { allowDirectMemberShare: boolean } {
    this.save({ ...this.data, allowDirectMemberShare: allow });
    return this.policy();
  }

  listAll(): SharedCatalogItem[] {
    return this.data.items.map(item => ({ ...item, enabledBy: { ...item.enabledBy } }));
  }

  byId(id: string): SharedCatalogItem | undefined {
    const found = this.data.items.find(item => item.id === id);
    return found ? { ...found, enabledBy: { ...found.enabledBy } } : undefined;
  }

  submit(
    input: SharedCatalogSubmission,
    actor: { principalId: string; name: string; admin: boolean; requestedTrack?: SharedCatalogTrack },
  ): { ok: true; item: SharedCatalogItem; strippedSlots: string[]; redactedCount: number } | { ok: false; reason: "volatile_path"; issues: string[] } {
    const persist = checkPersistencePaths(input);
    if (!persist.ok) return { ok: false, reason: "volatile_path", issues: persist.issues };

    const { sanitized, strippedSlots, redactedCount } = sanitizeSharedSubmission(input);
    const now = new Date().toISOString();
    // Every new item is shared: the required track promised an installation nothing performs (INV-2811).
    const track: SharedCatalogTrack = "shared";
    const status: SharedCatalogStatus = actor.admin || this.data.allowDirectMemberShare ? "published" : "pending_review";

    const item: SharedCatalogItem = {
      id: `shc_${randomUUID().slice(0, 8)}`,
      kind: input.kind,
      track,
      status,
      name: input.name.trim(),
      description: (input.description ?? "").trim(),
      version: (input.version ?? "1.0.0").trim() || "1.0.0",
      authorId: actor.principalId,
      authorName: actor.name || actor.principalId,
      ...sanitized,
      hasSetupScript: input.hasSetupScript === true,
      enabledBy: {},
      createdAt: now,
      updatedAt: now,
    };
    this.save({ ...this.data, items: [...this.data.items, item] });
    return { ok: true, item: { ...item, enabledBy: {} }, strippedSlots, redactedCount };
  }

  review(
    id: string,
    decision: { action: "approve_shared" | "reject"; note?: string },
  ): SharedCatalogItem | undefined {
    const existing = this.byId(id);
    if (!existing) return undefined;
    if (decision.action === "reject") {
      existing.status = "rejected";
    } else {
      existing.status = "published";
      existing.track = "shared";
    }
    if (decision.note !== undefined) existing.reviewNote = decision.note;
    existing.updatedAt = new Date().toISOString();
    this.save({ ...this.data, items: this.data.items.map(item => item.id === id ? existing : item) });
    return { ...existing, enabledBy: { ...existing.enabledBy } };
  }

  toggleForMember(id: string, principalId: string, boxId: string, enabled: boolean): SharedCatalogItem | undefined {
    const existing = this.byId(id);
    if (!existing || existing.status !== "published") return undefined;
    if (enabled) {
      existing.enabledBy[principalId] = { boxId, enabledAt: new Date().toISOString() };
    } else {
      delete existing.enabledBy[principalId];
    }
    existing.updatedAt = new Date().toISOString();
    this.save({ ...this.data, items: this.data.items.map(item => item.id === id ? existing : item) });
    return { ...existing, enabledBy: { ...existing.enabledBy } };
  }

  remove(id: string): boolean {
    const before = this.data.items.length;
    const items = this.data.items.filter(item => item.id !== id);
    if (items.length === before) return false;
    this.save({ ...this.data, items });
    return true;
  }
}
