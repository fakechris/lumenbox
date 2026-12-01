import { isBoxRegion, isBoxTimezone, type AgentboxConfig } from "../config.ts";
import { apiError } from "./api-error.ts";

export function boxSettingsChange(body: Record<string, unknown>, before: AgentboxConfig) {
  const { boxRegion, boxTimezone } = body;
  const timezone = typeof boxTimezone === "string" ? boxTimezone.trim() : boxTimezone;
  if (boxRegion !== undefined && boxRegion !== null && !isBoxRegion(boxRegion)) return { refused: apiError("box-region-invalid") };
  if (timezone !== undefined && timezone !== null && !isBoxTimezone(timezone)) return { refused: apiError("box-timezone-invalid") };
  return {
    changes: { boxRegion, boxTimezone: timezone },
    recreate: (boxRegion !== undefined && (boxRegion ?? undefined) !== before.boxRegion)
      || (timezone !== undefined && (timezone ?? undefined) !== before.boxTimezone),
    only: (boxRegion !== undefined || timezone !== undefined) && Object.keys(body).every(key => key === "boxRegion" || key === "boxTimezone"),
  };
}
