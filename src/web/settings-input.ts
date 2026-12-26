import type { AgentboxConfig } from "../config.ts";
import { providerNames } from "../host/provider.ts";
import { apiError } from "./api-error.ts";

export function settingsInput(body: Record<string, unknown>) {
  const providerValue = body.provider;
  if (
    typeof providerValue === "string" &&
    !providerNames().includes(providerValue.toLowerCase())
  ) {
    return { refused: apiError("provider-unknown-known", { provider: providerValue, known: providerNames().join(", ") }) };
  }

  // Host execution: a whole object or nothing. Enabling without a working
  // directory is refused here rather than saved and failed later.
  let hostExecChange: NonNullable<AgentboxConfig["hostExec"]> | null | undefined;
  if (body.hostExec !== undefined) {
    const incoming = (body.hostExec ?? {}) as { enabled?: unknown; cwd?: unknown };
    const enabled = incoming.enabled === true;
    const cwd = typeof incoming.cwd === "string" ? incoming.cwd.trim() : "";
    if (enabled && cwd === "") {
      return { refused: apiError("host-exec-needs-dir") };
    }
    hostExecChange =
      enabled || cwd !== "" ? { enabled, ...(cwd !== "" ? { cwd } : {}) } : null;
  }
  let startupItemChange: boolean | null | undefined;
  if (body.startupItem !== undefined) {
    startupItemChange = typeof body.startupItem === "boolean" ? body.startupItem : null;
  }
  // The box image override (INV-856). A value names what docker pulls when the
  // machine has no image — usually a mirror; an empty value clears back to the
  // release default. Applied on the next box start, like the rest of the file.
  let boxImageChange: string | null | undefined;
  if (body.boxImage !== undefined) {
    const value = typeof body.boxImage === "string" ? body.boxImage.trim() : "";
    boxImageChange = value !== "" ? value : null;
  }
  return { hostExecChange, startupItemChange, boxImageChange };
}
