import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { agentboxHome } from "../config.ts";

export interface TemplateRecipePathEntry {
  boxId: string;
  recipeDir: string;
  agentId: string;
}

interface TemplateRecipePathFile {
  version: 1;
  entries: TemplateRecipePathEntry[];
}

export class TemplateRecipePathError extends Error {
  readonly status: number = 500;
}

export class TemplateRecipePathConflict extends TemplateRecipePathError {
  override readonly status = 409;
}

export class TemplateRecipePathStore {
  constructor(private readonly path = join(agentboxHome(), "template-recipe-paths.json")) {}

  entries(): TemplateRecipePathEntry[] {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.path, "utf8"));
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return [];
      throw new TemplateRecipePathError(`Recipe path ownership data is unreadable; no changes were made: ${String(error)}`);
    }
    if (!isRecipePathFile(parsed)) throw new TemplateRecipePathError("Recipe path ownership data is invalid; no changes were made.");
    return parsed.entries;
  }

  pathForAgent(boxId: string, agentId: string): string | undefined {
    return this.entries().find(entry => entry.boxId === boxId && entry.agentId === agentId)?.recipeDir;
  }

  ownerOf(boxId: string, recipeDir: string): string | undefined {
    return this.entries().find(entry => entry.boxId === boxId && entry.recipeDir === recipeDir)?.agentId;
  }

  reserve(entries: readonly TemplateRecipePathEntry[]): void {
    const current = this.entries();
    const byPath = new Map(current.map(entry => [pathKey(entry.boxId, entry.recipeDir), entry]));
    for (const entry of entries) {
      const key = pathKey(entry.boxId, entry.recipeDir);
      const owner = byPath.get(key);
      if (owner !== undefined && owner.agentId !== entry.agentId) {
        throw new TemplateRecipePathConflict(`Recipe directory ${entry.recipeDir} is already reserved by another agent; no changes were made.`);
      }
      byPath.set(key, entry);
    }
    const file: TemplateRecipePathFile = { version: 1, entries: [...byPath.values()] };
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}

function pathKey(boxId: string, recipeDir: string): string {
  return `${boxId}\0${recipeDir}`;
}

function isRecipePathFile(value: unknown): value is TemplateRecipePathFile {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.entries)) return false;
  const keys = new Set<string>();
  return record.entries.every(entry => {
    if (typeof entry !== "object" || entry === null) return false;
    const row = entry as Record<string, unknown>;
    if (
      typeof row.boxId !== "string" || row.boxId.trim() === "" ||
      typeof row.recipeDir !== "string" || !isAbsolute(row.recipeDir) || normalize(row.recipeDir) !== row.recipeDir ||
      typeof row.agentId !== "string" || row.agentId.trim() === ""
    ) return false;
    const key = pathKey(row.boxId, row.recipeDir);
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return typeof error === "object" && error !== null && "code" in error;
}
