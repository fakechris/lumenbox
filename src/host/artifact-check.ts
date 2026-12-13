import { createHash } from "node:crypto";
import { workDir } from "./box-paths.ts";
import { DELIVERABLE_LIMIT_BYTES } from "./task-deliverables.ts";
import { readZip } from "./template-zip.ts";
import type { ToolContext } from "./tools.ts";
import type { Task } from "./tasks.ts";
import type { ExecResult } from "../protocol/index.ts";

type Fingerprint = { path: string; sha256: string };
export interface ArtifactCheck {
  turn: string;
  call: string;
  commandDigest: string;
  at: string;
  artifact: Fingerprint;
  sources: Fingerprint[];
  entry?: string;
  expectedDigest: string;
  stdoutDigest: string;
  exitCode: number;
  status: "equal" | "different" | "failed" | "changed";
  generation?: number;
  epoch?: number;
  by: string;
}
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const unavailable = "No comparison recorded. Use check=[absolute output path (optionally #ZIP-entry), original input path, ...] with stable local files and foreground stdout.";

// Only observe the admitted bash invocation. Never execute a verifier on the host or
// grant an additional tool. The comparison says nothing about independence of method.
export async function beginComparison(raw: unknown, context: ToolContext, command: string) {
  if (raw === undefined) return;
  const { box, tasks, taskBinding, toolUseId: call, turnId: turn } = context;
  const task = taskBinding && tasks?.get(taskBinding.taskId);
  if (!task || !tasks || !call || !turn || !box || task.assigneeId !== context.agent.id ||
    !Array.isArray(raw) || raw.length < 2 || raw.length > 9 || !raw.every(p => typeof p === "string" && p.length <= 2048)) return unavailable;
  const root = workDir({ kind: context.boxKind, workDir: context.boxWorkDir });
  const [path, entry, extra] = String(raw[0]).split("#");
  const paths: string[] = [path!, ...raw.slice(1)];
  if (extra !== undefined || entry === "" || new Set(paths).size !== paths.length ||
    paths.some(p => !p.startsWith(root + "/") || p.slice(root.length + 1).split("/").some(s => !s || s === ".." || s === "."))) return unavailable;
  const sample = async () => {
    let limit = DELIVERABLE_LIMIT_BYTES;
    const fingerprints: Fingerprint[] = [];
    let expected: Buffer | undefined;
    for (const file of paths) {
      context.signal?.throwIfAborted();
      const { base64, size } = await box.downloadFile(file);
      if (size > limit) return;
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length !== size) return;
      limit -= size;
      fingerprints.push({ path: file, sha256: hash(bytes) });
      if (file !== path) continue;
      if (entry === undefined) expected = bytes;
      else {
        const zip = readZip(bytes, { maxEntries: 256, maxTotalBytes: 32 << 20, maxFileBytes: 16 << 20 });
        if ("problem" in zip) return;
        expected = zip.files.get(entry);
      }
    }
    if (!expected?.length) return;
    return { fingerprints, expectedDigest: hash(expected) };
  };
  const before = await sample().catch(() => undefined);
  context.signal?.throwIfAborted();
  if (!before) return unavailable;
  const state = task.workRoot?.state;
  return async (result: ExecResult) => {
    if (result.still_running) return "Comparison pending work cannot be certified. Run a foreground check when ready.";
    const after = await sample().catch(() => undefined);
    const current = tasks.get(task.id);
    if (!current || current.assigneeId !== task.assigneeId || state?.epoch !== current.workRoot?.state.epoch ||
      state?.generation !== current.workRoot?.state.generation || current.workRoot?.state.status === "cancelled" || context.signal?.aborted) return unavailable;
    const stdoutDigest = hash(result.stdout);
    const status = result.timed_out || result.exit_code !== 0 ? "failed" :
      JSON.stringify(before) !== JSON.stringify(after) ? "changed" : before.expectedDigest === stdoutDigest ? "equal" : "different";
    tasks.recordComparison(current, {
      turn, call, commandDigest: hash(command), at: new Date().toISOString(), by: context.agent.id,
      artifact: before.fingerprints[0]!, sources: before.fingerprints.slice(1), ...(entry ? { entry } : {}),
      expectedDigest: before.expectedDigest, stdoutDigest, status, exitCode: result.exit_code,
      ...(state ? { generation: state.generation, epoch: state.epoch } : {}),
    });
    return `Comparison: ${status}. Only checks stdout bytes against the named output. Independence and correctness require separate evidence.`;
  };
}

export function checksFor(task: Task, path: string, digest: string) {
  const latest = new Map<string, ArtifactCheck>();
  for (const row of task.comparisons ?? []) {
    if (row.artifact.path === path && row.by === task.assigneeId && row.generation === task.workRoot?.state.generation &&
      row.epoch === task.workRoot?.state.epoch) latest.set(row.entry ?? "", row);
  }
  return [...latest.values()].filter(row => row.artifact.sha256 === digest);
}
