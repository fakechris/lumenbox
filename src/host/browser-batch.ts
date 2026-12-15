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
  sent?: boolean; navigated?: boolean;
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
    // A sent action without an expected postcondition is usable only with a fresh
    // observation. The rendered page and the diagnostic can both contain arbitrary text.
    const meta = stepRun;
    const observed = stepRun.sent === true && !!meta.snapshotId && !!meta.url;
    const unverifiedWriteOk = observed && effective.expect === undefined &&
      stepRun.outcome === "unknown" && stepRun.approval === undefined;
    const stoppedOutcome = !observed || !stepRun.outcome ||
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
        outcome: stepRun.outcome === "ok" || !stepRun.outcome ? "unknown" : stepRun.outcome,
        ...(stepRun.approval !== undefined ? { approval: stepRun.approval } : {}),
      };
    }

    completed.push(`  ${i + 1}. ok — ${label}`);
    lastText = stepRun.text;
    if (meta.snapshotId !== undefined) currentSnapshot = meta.snapshotId;

    if (
      (stepRun.navigated || (lastUrl !== undefined && meta.url !== lastUrl)) &&
      i < steps.length - 1
    ) {
      const skipped = steps.length - 1 - i;
      return {
        outcome: "unknown", isError: true,
        text:
          `Batch stopped after step ${i + 1}/${steps.length} (${label}) because the page navigated ` +
          `from ${lastUrl ?? "the initial page"} to ${meta.url}; skipped ${skipped} remaining step(s).\n` +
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
