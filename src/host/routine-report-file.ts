import { observedProgress, progressFor, type Observation } from "./review-observation.ts";
import { hostTokens } from "../config.ts";
import { outboundRedactor } from "./redact-outbound.ts";
import type { RoutineRunMarks } from "./routine-outcome.ts";
import type { ToolContext } from "./tools.ts";
import type { ReadFileResult } from "../protocol/index.ts";

// Reuse a full read or acknowledged whole-file write. No new file authority, directory scan or
// second read after the file may have changed. Only the live run holds the copy.
type Report = { path: string; name: string; text: string; progress?: Observation };
type Slot = { observed?: { path: string; progress: Observation }; always: boolean; read?: Report; selected?: Report | false };
const slots = new WeakMap<RoutineRunMarks, Slot>();

export function enableMainReport(run: RoutineRunMarks, always = false) {
  slots.set(run, { always });
}

export function reportRead(context: Pick<ToolContext, "conversation" | "routineRunOf" | "vault">, path: string) {
  if (!context.conversation || !context.routineRunOf || !/(?:\.md$|(?:^|\/)progress\.json$)/i.test(path)) return;
  const run = context.routineRunOf?.(context.conversation);
  const slot = run?.state === "taken" && slots.get(run);
  if (!slot) return;
  if (/(?:^|\/)progress\.json$/.test(path)) {
    delete slot.observed;
    return (file: Omit<ReadFileResult, "total_lines">) => {
      const progress = !file.truncated && observedProgress(file.content);
      if (progress) slot.observed = { path: file.path, progress };
    };
  }
  delete slot.read;
  return (file: Omit<ReadFileResult, "total_lines">) => {
    if (file.truncated || !file.content.trim() || !/\.md$/i.test(file.path)) return;
    const redact = outboundRedactor([...(context.vault?.heldValues() ?? []), ...hostTokens()]);
    const name = redact(file.path.split("/").pop()!);
    const progress = progressFor(slot.observed, file.path);
    slot.read = { path: file.path, name, text: redact(file.content), ...(progress ? { progress } : {}) };
  };
}

export function chooseMainReport(run: RoutineRunMarks, path: unknown): string {
  const slot = slots.get(run);
  if (!slot) return "";
  delete slot.selected;
  const outcome = run.declared?.outcome;
  if (outcome !== "done" && !(slot.always && (outcome === "failed" || outcome === "blocked"))) return "";
  if (path === undefined) return run.declared?.outcome === "done" ? " Text only. Include links in your reply. No files will be attached." : "";
  slot.selected = slot.read && slot.read.path === path ? slot.read : false;
  return slot.selected
    ? " The host will use the selected Markdown in main. No need to copy it. Do not claim delivery."
    : outcome !== "done" ? " No matching read. Only the run status will reach main."
    : " No matching full Markdown read or write. Your final text will go to main. Include the report and links there.";
}

export function selectedMainReport(run: RoutineRunMarks | undefined) {
  return run && slots.get(run)?.selected;
}
