// Keep one spelling in the model schema. Accept explicit seconds from clients
// without changing the units for Jobs.wait or the lifetime of a background job.
export const shellTimeoutSchema = {
  type: "integer" as const,
  description: "Foreground limit in ms. Default 120000, maximum 600000.",
};

export function shellTimeout(input: Record<string, unknown>): number | undefined | string {
  if (input.background === true) return;
  let requested: number | undefined;
  for (const key of ["timeout_ms", "timeoutSeconds", "timeout_seconds"]) {
    const raw = input[key];
    if (raw === undefined) continue;
    const scale = key === "timeout_ms" ? 1 : 1000;
    const ms = typeof raw === "number" ? Math.round(raw * scale) : NaN;
    // The Box client adds 15 seconds to the HTTP timer. Overflow would fire it immediately.
    if (ms / scale !== raw || !Number.isSafeInteger(ms) || ms <= 0 || ms > 2_147_483_647 - 15_000 || (requested !== undefined && requested !== ms)) {
      return "Command not started. Use timeout_ms alone in positive whole milliseconds (e.g. 120000). timeoutSeconds and timeout_seconds are seconds and must agree.";
    }
    requested = ms;
  }
  return requested;
}
