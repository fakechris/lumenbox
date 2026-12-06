/**
 * Per-principal default approval policy preferences (INV-2778):
 *   - `important_only`: ask before important or irreversible actions (default)
 *   - `always_ask`: ask before every tool action
 *
 * Stored in `<home>/permissions-prefs.json` with atomic rename writes.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { agentboxHome } from "../config.ts";

export type ApprovalDefaultMode = "important_only" | "always_ask";

export interface PrincipalPermissionPref {
  defaultMode: ApprovalDefaultMode;
  updatedAt: string;
}

interface PermissionsPrefsFile {
  principals: Record<string, PrincipalPermissionPref>;
}

export function permissionsPrefsPath(home: string = agentboxHome()): string {
  return join(home, "permissions-prefs.json");
}

function normalizeMode(value: unknown): ApprovalDefaultMode | undefined {
  if (value === "important_only" || value === "always_ask") return value;
  return undefined;
}

export class PermissionsPrefsStore {
  private data: PermissionsPrefsFile = { principals: {} };
  private readonly filePath: string;

  constructor(home: string = agentboxHome()) {
    this.filePath = permissionsPrefsPath(home);
    this.reload();
  }

  reload(): void {
    this.data = { principals: {} };
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<PermissionsPrefsFile>;
      if (raw && typeof raw.principals === "object" && raw.principals !== null) {
        for (const [key, entry] of Object.entries(raw.principals)) {
          const mode = normalizeMode(entry?.defaultMode);
          if (mode !== undefined) {
            this.data.principals[key] = {
              defaultMode: mode,
              updatedAt: typeof entry?.updatedAt === "string" ? entry.updatedAt : "",
            };
          }
        }
      }
    } catch {
      this.data = { principals: {} };
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.filePath);
  }

  private keyOf(principalId?: string): string {
    return principalId && principalId.trim() !== "" ? principalId.trim() : "default";
  }

  get(principalId?: string): PrincipalPermissionPref {
    const existing = this.data.principals[this.keyOf(principalId)];
    if (existing) return { ...existing };
    return { defaultMode: "important_only", updatedAt: "" };
  }

  setMode(principalId: string | undefined, mode: ApprovalDefaultMode, now: string = new Date().toISOString()): PrincipalPermissionPref {
    const key = this.keyOf(principalId);
    const next: PrincipalPermissionPref = { defaultMode: mode, updatedAt: now };
    this.data.principals[key] = next;
    this.save();
    return { ...next };
  }

  reset(principalId: string | undefined, now: string = new Date().toISOString()): PrincipalPermissionPref {
    return this.setMode(principalId, "important_only", now);
  }
}

export function maskAccountIdentifier(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  const at = value.indexOf("@");
  if (at > 0 && at < value.length - 1) {
    const user = value.slice(0, at);
    const domain = value.slice(at + 1);
    const dot = domain.lastIndexOf(".");
    const maskedUser = `${user[0]}***`;
    if (dot > 0 && dot < domain.length - 1) {
      return `${maskedUser}@${domain[0]}***${domain.slice(dot)}`;
    }
    return `${maskedUser}@${domain[0]}***`;
  }
  if (value.length <= 2) return `${value[0]}***`;
  return `${value.slice(0, 2)}***${value.slice(-1)}`;
}
