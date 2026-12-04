/**
 * Lightweight declarative action batching for `browser_act` (INV-2730).
 *
 * Lets an agent fill a multi-field form and submit it in one turn via `actions: [...]`
 * without adding a new tool or JS interpreter. Every step runs through the same host
 * dispatch + 428 irreversible/sensitive-input policy gate, chains fresh snapshot ids on
 * the same URL, and short-circuits immediately on failure, approval wait, or navigation.
 */

import type { Outcome } from "../protocol/index.ts";

export const MAX_BROWSER_BATCH_STEPS = 12;

const VALID_ACTIONS = new Set(["click", "type", "key", "hover"]);

export interface BrowserBatchStep {
  action: string;
  ref?: string;
  snapshot?: string;
  find?: Record<string, unknown>;
  expect?: Record<string, unknown>;
  text?: string;
  key?: string;
  replace?: boolean;
}

export interface BrowserBatchOutcome {
  text: string;
  isError?: boolean;
  outcome?: Outcome;
  approval?: { id: string };
}

export interface BrowserBatchStepRun extends BrowserBatchOutcome {
  snapshotId?: string;
  url?: string;
}

export function parseBrowserBatch(
  input: Record<string, unknown>
): { steps: BrowserBatchStep[]; topSnapshot?: string } | { error: string } | undefined {
  if (input.actions === undefined) return undefined;
  if (!Array.isArray(input.actions) || input.actions.length === 0) {
    return { error: "actions must be a non-empty array of browser_act steps." };
  }
  if (input.actions.length > MAX_BROWSER_BATCH_STEPS) {
    return {
      error: `actions supports at most ${MAX_BROWSER_BATCH_STEPS} steps per call (got ${input.actions.length}).`,
    };
  }
  const steps: BrowserBatchStep[] = [];
  for (let i = 0; i < input.actions.length; i++) {
    const raw = input.actions[i];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `actions[${i}] must be an object.` };
    }
    const obj = raw as Record<string, unknown>;
    const action = typeof obj.action === "string" ? obj.action : "";
    if (!VALID_ACTIONS.has(action)) {
      return {
        error: `actions[${i}].action must be one of click, type, key, hover (got "${action}").`,
      };
    }
    steps.push({
      action,
      ...(typeof obj.ref === "string" ? { ref: obj.ref } : {}),
      ...(typeof obj.snapshot === "string" && obj.snapshot !== "" ? { snapshot: obj.snapshot } : {}),
      ...(obj.find !== null && typeof obj.find === "object" && !Array.isArray(obj.find)
        ? { find: obj.find as Record<string, unknown> }
        : {}),
      ...(obj.expect !== null && typeof obj.expect === "object" && !Array.isArray(obj.expect)
        ? { expect: obj.expect as Record<string, unknown> }
        : {}),
      ...(typeof obj.text === "string" ? { text: obj.text } : {}),
      ...(typeof obj.key === "string" ? { key: obj.key } : {}),
      ...(typeof obj.replace === "boolean" ? { replace: obj.replace } : {}),
    });
  }
  const topSnapshot =
    typeof input.snapshot === "string" && input.snapshot !== "" ? input.snapshot : undefined;
  return { steps, topSnapshot };
}

export function extractSnapshotMeta(rendered: string): { snapshotId?: string; url?: string } {
  const line = rendered
    .split("\n")
    .find((entry) => entry.includes(" — ") && (entry.startsWith("Snapshot ") || / — [a-z]+:/i.test(entry)));
  if (!line) return {};
  const idMatch = /^Snapshot\s+([^\s:]+):/.exec(line);
  const urlMatch = / — (\S+)\s*$/.exec(line);
  return {
    ...(idMatch ? { snapshotId: idMatch[1] } : {}),
    ...(urlMatch ? { url: urlMatch[1] } : {}),
  };
}

function describeStep(step: BrowserBatchStep): string {
  const target = step.ref
    ? ` ref=${step.ref}`
    : step.find
      ? ` find=${JSON.stringify(step.find)}`
      : step.key
        ? ` key=${step.key}`
        : "";
  return `${step.action}${target}`;
}

export async function runBrowserActBatch(
  steps: readonly BrowserBatchStep[],
  topSnapshot: string | undefined,
  runStep: (step: BrowserBatchStep, index: number) => Promise<BrowserBatchStepRun>
): Promise<BrowserBatchOutcome> {
  let currentSnapshot = topSnapshot;
  let lastUrl: string | undefined;
  const completed: string[] = [];
  let lastText = "";

  for (let i = 0; i < steps.length; i++) {
    const base = steps[i]!;
    const effective: BrowserBatchStep = {
      ...base,
      ...(base.snapshot === undefined && currentSnapshot !== undefined
        ? { snapshot: currentSnapshot }
        : {}),
    };
    const label = describeStep(effective);
    const stepRun = await runStep(effective, i);
    const meta =
      stepRun.snapshotId !== undefined || stepRun.url !== undefined
        ? { snapshotId: stepRun.snapshotId, url: stepRun.url }
        : extractSnapshotMeta(stepRun.text);

    // Unverified writes without an `expect` clause legitimately return outcome="unknown"
    // alongside a fresh snapshot (protocol/index.ts actionOutcome). Only stop on an actual
    // refusal, failure, approval wait, or missing/broken post-action snapshot.
    const unverifiedWriteOk =
      stepRun.outcome === "unknown" &&
      stepRun.approval === undefined &&
      meta.snapshotId !== undefined &&
      !stepRun.text.includes("The action may have been sent");
    const stoppedOutcome =
      stepRun.outcome === "failed" ||
      stepRun.outcome === "refused" ||
      stepRun.approval !== undefined ||
      (!unverifiedWriteOk && (stepRun.isError === true || stepRun.outcome === "unknown"));

    if (stoppedOutcome) {
      const prefix =
        completed.length > 0 ? `\nCompleted prefix:\n${completed.join("\n")}\n` : "\n";
      const header = `Batch stopped at step ${i + 1}/${steps.length} (${label}) after ${completed.length} completed step(s).`;
      return {
        text: `${header}${prefix}\n${stepRun.text}`,
        isError: true,
        outcome: stepRun.outcome ?? "failed",
        ...(stepRun.approval !== undefined ? { approval: stepRun.approval } : {}),
      };
    }

    completed.push(`  ${i + 1}. ok — ${label}`);
    lastText = stepRun.text;
    if (meta.snapshotId !== undefined) currentSnapshot = meta.snapshotId;

    if (
      lastUrl !== undefined &&
      meta.url !== undefined &&
      meta.url !== lastUrl &&
      i < steps.length - 1
    ) {
      const skipped = steps.length - 1 - i;
      return {
        outcome: "ok",
        text:
          `Batch stopped after step ${i + 1}/${steps.length} (${label}) because the page navigated ` +
          `from ${lastUrl} to ${meta.url}; skipped ${skipped} remaining step(s).\n` +
          `Steps:\n${completed.join("\n")}\n\n${lastText}`,
      };
    }
    if (meta.url !== undefined) lastUrl = meta.url;
  }

  return {
    outcome: "ok",
    text: `Batch completed (${steps.length}/${steps.length} steps):\n${completed.join("\n")}\n\n${lastText}`,
  };
}
