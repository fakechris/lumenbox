import type { HealthResult } from "../protocol/index.ts";

/** The image contract is sealed during the build. A daemon build alone cannot identify its image.
 * Only allow the UTC stamp and optional numeric version and revision, including on ledger replay. */
export function imageStamp(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ(?:@\d{1,6}\.\d{1,6}\.\d{1,6}(?:\+[a-f0-9]{7,40})?)?$/.test(value)) return;
  const date = new Date(value.slice(0, 20));
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19)) return value;
}

export function observedImage(health: HealthResult): string | undefined {
  const at = health.contract?.builtAt;
  if (health.ok !== true || health.contract?.contract !== 1 || typeof at !== "string" || at.length !== 20 || !imageStamp(at)) return;
  const { version, commit } = health.build ?? {};
  if (typeof version !== "string") return at;
  const revision = typeof commit === "string" && /^[a-f0-9]{7,40}$/.test(commit) ? "+" + commit : "";
  return imageStamp(at + "@" + version + revision) ?? at;
}
