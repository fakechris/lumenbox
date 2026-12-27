/**
 * Settings → Model → Decision model (INV-1412): one switch per judgement point and the key.
 */

import { jevSwitch, typesafeToken } from "../config.ts";
import type { JevMode, JevPoint } from "../host/jev.ts";
import { apiError, type ApiError } from "./api-error.ts";

/** Every point, what it does in a sentence, and which modes it allows. */
export const JEV_POINTS: { point: JevPoint; label: string; modes: JevMode[] }[] = [
  { point: "memory_judge", label: "Memory: judge each new memory before it is kept", modes: ["off", "shadow", "on"] },
  { point: "answer_review", label: "Replies: check that a reply answers the request", modes: ["off", "shadow", "on"] },
  { point: "memory_select", label: "Memory: choose which memories each turn sees", modes: ["off", "shadow", "on"] },
  { point: "auto_review", label: "Tool calls: compare with the authorisation review (never decides)", modes: ["off", "shadow"] },
  { point: "routine_resolve", label: "Routines: decide whether a result interrupts anyone", modes: ["off", "shadow", "on"] },
  { point: "computer_verify", label: "Desktop: check the screen matches what an action expected", modes: ["off", "shadow", "on"] },
  { point: "computer_wait", label: "Desktop: wait until the screen shows something", modes: ["off", "on"] },
  { point: "computer_click", label: "Desktop: click a control by its description", modes: ["off", "on"] },
  { point: "computer_guard", label: "Desktop: confirm each input batch before execution", modes: ["off", "shadow", "on"] },
];

/** What GET /api/jev answers: whether a key exists (never the key), and each point's mode. */
export function jevSettings(): { keyPresent: boolean; points: { point: JevPoint; label: string; modes: JevMode[]; mode: JevMode }[] } {
  return {
    keyPresent: typesafeToken() !== undefined,
    points: JEV_POINTS.map(entry => {
      const mode = jevSwitch(entry.point);
      return { ...entry, mode: entry.modes.includes(mode) ? mode : "off" };
    }),
  };
}

/** The config env change a POST /api/jev body asks for, or why it cannot be saved. */
export function jevSettingsChange(body: Record<string, unknown>): { env: Record<string, string | null> } | ApiError {
  const env: Record<string, string | null> = {};
  const points = (body.points ?? {}) as Record<string, unknown>;
  for (const [point, mode] of Object.entries(points)) {
    const entry = JEV_POINTS.find(candidate => candidate.point === point);
    if (entry === undefined) return apiError("jev-point-unknown", { point });
    if (typeof mode !== "string" || !entry.modes.includes(mode as JevMode)) return apiError("jev-mode", { point, modes: entry.modes.join(", ") });
    env[`AGENTBOX_JEV_${point.toUpperCase()}`] = mode === "off" ? null : mode;
  }
  if (typeof body.key === "string" && body.key.trim() !== "") env.TYPESAFE_TOKEN = body.key.trim();
  return { env };
}
