/**
 * Metadata ledger for opt-in single-site browser sessions imported into boxes (INV-2731):
 * `<home>/browser-sessions.json`.
 *
 * Stores ONLY non-secret metadata (boxId, display, domain, origin, source, counts, timestamp)
 * so Settings can display active imported sites and offer one-click revoke. Cookie and storage
 * values are NEVER written to disk here.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SiteSessionRecord } from "../protocol/browser-session.ts";

export const BROWSER_SESSIONS_FILE = "browser-sessions.json";

function recordId(boxId: string, display: number, domain: string): string {
  return `${boxId}:${display}:${domain}`;
}

export class BrowserSessionStore {
  private readonly path: string;
  private records: SiteSessionRecord[];

  constructor(home: string) {
    this.path = join(home, BROWSER_SESSIONS_FILE);
    this.records = this.read();
  }

  private read(): SiteSessionRecord[] {
    if (!existsSync(this.path)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { sessions?: unknown };
      if (!Array.isArray(parsed.sessions)) return [];
      return parsed.sessions.filter(
        (item): item is SiteSessionRecord =>
          item !== null &&
          typeof item === "object" &&
          typeof (item as SiteSessionRecord).domain === "string" &&
          typeof (item as SiteSessionRecord).boxId === "string"
      );
    } catch {
      return [];
    }
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ sessions: this.records }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.path);
  }

  list(): SiteSessionRecord[] {
    return this.records.map((r) => ({ ...r }));
  }

  upsert(input: Omit<SiteSessionRecord, "id">): SiteSessionRecord {
    const id = recordId(input.boxId, input.display, input.domain);
    const next: SiteSessionRecord = { id, ...input };
    this.records = [...this.records.filter((r) => r.id !== id), next];
    this.save();
    return { ...next };
  }

  /** Every record of one box, when its browser profiles were cleared (a hand-over, INV-2755): none of those sessions is there any more. */
  forgetBox(boxId: string): void {
    const kept = this.records.filter((r) => r.boxId !== boxId);
    if (kept.length === this.records.length) return;
    this.records = kept;
    this.save();
  }

  remove(boxId: string, display: number, domain: string): boolean {
    const id = recordId(boxId, display, domain);
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    if (this.records.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
}
