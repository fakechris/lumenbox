import { createHash, randomUUID } from "node:crypto";
import type { ParsedSkill } from "./skills.ts";

/** Display labels only. Neither box membership nor the choice of runner reads them. */
export interface RoutineProcess {
  name: string;
  owners: string[];
  role?: string;
  /** Parsed SKILL.md, including the instructions. Never used as an approval fingerprint. */
  revision: string;
  amendment?: string;
  guidanceInactive?: boolean;
  /** Complete definition read for this run, including helper scripts. */
  definition?: string;
}

export interface RoutineOrigin {
  key: string;
  runId: string;
  messageId: string;
  inputDigest: string;
  /** Boundary before historical answers and receipts, captured by the scheduler. */
  definition?: string;
  triggerLength?: number;
  resumedFrom?: string;
}

/** Allocate the input reference before calling into the runner so interruption cannot erase it. */
export function routineSource(run: { id: string; key: string }, prompt: string): RoutineOrigin {
  return { key: run.key, runId: run.id, messageId: randomUUID(), inputDigest: createHash("sha256").update(prompt).digest("hex") };
}

const clean = (value: unknown) => typeof value === "string" ? value.replace(/[\r\n"]/g, " ").trim() : "";

export function processFields(body: Record<string, unknown>): string {
  if (!clean(body.process)) return "";
  return ["process", "process_owners", "process_role"].flatMap(key => {
    const label = clean(body[key]);
    return label ? [key + ': "' + label + '"\n'] : [];
  }).join("");
}

export function processOf({ meta, body }: ParsedSkill): { process?: RoutineProcess } {
  const name = clean(meta.process);
  if (!name) return {};
  const owners = [...new Set(clean(meta.process_owners).split(/[,，]/).map(clean).filter(Boolean))];
  const role = clean(meta.process_role);
  const revision = createHash("sha256").update(JSON.stringify([meta, body])).digest("hex");
  return { process: { name, owners, ...(role ? { role } : {}), revision } };
}
