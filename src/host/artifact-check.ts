import { requestId, sameRequest } from "./delivery-evidence.ts";
import { createHash } from "node:crypto";
import { workDir } from "./box-paths.ts";
import { DELIVERABLE_LIMIT_BYTES } from "./task-deliverables.ts";
import { readZip } from "./template-zip.ts";
import type { ToolContext } from "./tools.ts";
import { isLive, type Task } from "./tasks.ts";
import type { ExecResult } from "../protocol/index.ts";

type Fingerprint = { path: string; sha256: string };
export interface ArtifactCheck {
  request?: string;
  /** An already delivered snapshot, pinned before the command began. */
  deliveryId?: string;
  mode?: "reference" | "extract";
  reference?: Pick<ArtifactCheck, "turn" | "call" | "commandDigest">;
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
  status: "equal" | "different" | "failed" | "changed" | "pending";
  generation?: number;
  epoch?: number;
  by: string;
}
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const unavailable = "No comparison recorded. Use check=[absolute output path (optionally #ZIP-entry), original input path, ...] with stable local files and foreground stdout.";

function firstDifferingByte(expected: Buffer, actual: Buffer): number {
  let offset = 0;
  while (offset < expected.length && expected[offset] === actual[offset]) offset++;
  return offset;
}

// Only observe the admitted bash invocation. Never execute a verifier on the host or
// grant an additional tool. The comparison says nothing about independence of method.
export async function beginComparison(raw: unknown, context: ToolContext, command: string) {
  if (raw === undefined) return;
  const { box, tasks, taskBinding, toolUseId: call, turnId: turn } = context;
  const mode = Array.isArray(raw) && (raw[0] === "reference" || raw[0] === "extract") ? raw[0] as "reference" | "extract" : undefined;
  if (mode) raw = (raw as string[]).slice(1);
  const task = taskBinding && tasks?.get(taskBinding.taskId);
  if (!task || !tasks || !call || !turn || !box || task.assigneeId !== context.agent.id ||
    !Array.isArray(raw) || raw.length < 2 || raw.length > 9 || !raw.every(p => typeof p === "string" && p.length <= 2048)) return unavailable;
  const root = workDir({ kind: context.boxKind, workDir: context.boxWorkDir });
  const [path, entry, extra] = String(raw[0]).split("#");
  const paths: string[] = [path!, ...raw.slice(1)];
  const problem = (reason: string) => `No comparison recorded. ${reason}`;
  const role = (index: number) => index === 0 ? "output" : `original input ${index}`;
  if (extra !== undefined || entry === "") return problem("Use output.zip#entry with one non-empty member name.");
  if (new Set(paths).size !== paths.length) return problem("Use distinct paths for the output and each original input.");
  for (const [index, file] of paths.entries()) {
    if (!file.startsWith(root + "/") || file.slice(root.length + 1).split("/").some(s => !s || s === ".." || s === "."))
      return problem(`The ${role(index)} must use an absolute path under ${root}/ without traversal. Name the actual output first and print the recomputation to stdout.`);
  }
  const sample = async (stdout?: string) => {
    let limit = DELIVERABLE_LIMIT_BYTES;
    const fingerprints: Fingerprint[] = [];
    let expected: Buffer | undefined;
    for (const [index, file] of paths.entries()) {
      context.signal?.throwIfAborted();
      const download = await box.downloadFile(file).catch(() => undefined);
      if (!download) return `The ${role(index)} could not be read. Check its path and access before retrying.`;
      const { base64, size } = download;
      if (size > limit) return `The ${role(index)} exceeds the remaining comparison size limit of ${limit} bytes.`;
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length !== size) return `Incomplete read of ${role(index)}. Retry with stable files.`;
      limit -= size;
      fingerprints.push({ path: file, sha256: hash(bytes) });
      if (file !== path) continue;
      if (entry === undefined) expected = bytes;
      else {
        const zip = readZip(bytes, { maxEntries: 256, maxTotalBytes: 32 << 20, maxFileBytes: 16 << 20 });
        if ("problem" in zip) return "Cannot read the output as a supported ZIP archive.";
        expected = zip.files.get(entry);
        if (!expected) return "Output ZIP member not found. Check its exact path inside the archive.";
      }
    }
    if (!expected?.length) return "The output is empty. Check the selected file or ZIP member.";
    const snapshot = { fingerprints, expectedDigest: hash(expected), size: expected.length };
    // Only retain digests while the command runs. Locate a mismatch on the second read, never echo file contents.
    const offset = stdout !== undefined && !mode ? firstDifferingByte(expected, Buffer.from(stdout)) : undefined;
    return { snapshot, offset };
  };
  // For formats that cannot be compared verbatim, observe two separately admitted commands.
  // Bind the second to the reference already present before it runs, not one that arrives later.
  const latest = (t: Task) => t.comparisons?.findLast(row => row.artifact.path === path && row.entry === entry && sameRequest(t, row));
  const prior = mode === "extract" ? latest(task) : undefined;
  const initial = await sample().catch(() => "Unable to read the files. Check paths and access.");
  context.signal?.throwIfAborted();
  if (typeof initial === "string") return problem(initial);
  const before = initial.snapshot;
  const state = task.workRoot?.state;
  const delivered = task.deliverables?.findLast(file => file.path === path);
  const deliveryId = delivered && delivered.sha256 === before.fingerprints[0]?.sha256 &&
    delivered.by === context.agent.id && delivered.request === requestId(task) &&
    delivered.generation === state?.generation && delivered.epoch === state?.epoch ? delivered.id : undefined;
  return async (result: ExecResult) => {
    if (result.still_running) return "Comparison pending work cannot be certified. Run a foreground check when ready.";
    const after = await sample(result.stdout).catch(() => "Unable to re-read the files. Check paths and access.");
    const current = tasks.get(task.id);
    if (!current || !isLive(current.status) || current.proposedBy !== undefined || requestId(task) !== requestId(current) || current.assigneeId !== task.assigneeId || state?.epoch !== current.workRoot?.state.epoch ||
      state?.generation !== current.workRoot?.state.generation || current.workRoot?.state.status === "cancelled" || context.signal?.aborted) return unavailable;
    const stdoutDigest = hash(result.stdout);
    const commandDigest = hash(command);
    const reference = prior?.mode === "reference" && prior.status === "pending" && latest(current) === prior &&
      prior.commandDigest !== commandDigest && (prior.turn !== turn || prior.call !== call) &&
      JSON.stringify([prior.artifact, ...prior.sources]) === JSON.stringify(before.fingerprints) ? prior : undefined;
    const expectedDigest = mode === "extract" ? reference?.stdoutDigest : mode === "reference" ? stdoutDigest : before.expectedDigest;
    const status = result.timed_out || result.exit_code !== 0 || mode && !result.stdout.trim() ? "failed" :
      typeof after === "string" || JSON.stringify(before) !== JSON.stringify(after.snapshot) || !expectedDigest ? "changed" :
      mode === "reference" ? "pending" : expectedDigest === stdoutDigest ? "equal" : "different";
    tasks.recordComparison(current, {
      request: requestId(task), ...(deliveryId ? { deliveryId } : {}), turn, call, commandDigest, at: new Date().toISOString(), by: context.agent.id,
      artifact: before.fingerprints[0]!, sources: before.fingerprints.slice(1), ...(entry ? { entry } : {}),
      ...(mode ? { mode } : {}),
      ...(reference ? { reference: { turn: reference.turn, call: reference.call, commandDigest: reference.commandDigest } } : {}),
      expectedDigest: expectedDigest ?? "", stdoutDigest, status, exitCode: result.exit_code,
      ...(state ? { generation: state.generation, epoch: state.epoch } : {}),
    });
    if (typeof after === "string") return `Comparison: ${status}. Recheck failed. ${after}`;
    if (!mode && status === "different") return `Comparison: different. First difference at byte offset ${after.offset} (zero-based). Output file or entry: ${before.size} bytes. Command stdout: ${Buffer.byteLength(result.stdout)} bytes. ` +
      "Print only recomputed data. Check line endings and headers. Do not copy the answer or change it to pass. If formats differ, use reference and extract with identical paths.";
    if (status === "pending") return "Reference saved. Print the corresponding values from the artifact with another command, replacing reference with extract in check.";
    if (mode === "extract" && !reference) return "No matching reference. Start again with reference, then extract using a distinct command and the same files.";
    const applied = deliveryId && current.deliverables?.findLast(file => file.path === path)?.id === deliveryId;
    const target = applied ? "Recorded on the delivered snapshot. No need to deliver unchanged bytes again. " : "";
    return `Comparison: ${status}. ${target}Only compares ${mode ? "the two commands’ outputs" : "stdout bytes against the named output"}. ` +
      "Independence and correctness require separate evidence.";
  };
}

export function checksFor(task: Task, path: string, digest: string) {
  const latest = new Map<string, ArtifactCheck>();
  for (const row of task.comparisons ?? []) {
    if (row.artifact.path === path && sameRequest(task, row)) latest.set(row.entry ?? "", row);
  }
  return [...latest.values()].filter(row => row.artifact.sha256 === digest);
}

/** Revalidate declared inputs at delivery. A read failure loses the comparison, never the download.
 * Bound the total read across ZIP members and read each shared input only once. */
export async function deliveryChecks(rows: ArtifactCheck[], box: NonNullable<ToolContext["box"]>, signal?: AbortSignal) {
  if (!rows.length) return rows;
  const observed = new Map<string, string | undefined>();
  let remaining = DELIVERABLE_LIMIT_BYTES;
  for (const row of rows) {
    if (row.status !== "equal") continue;
    for (const input of row.sources) {
      if (observed.has(input.path)) continue;
      signal?.throwIfAborted();
      observed.set(input.path, undefined);
      if (remaining <= 0) continue;
      try {
        const { base64, size } = await box.downloadFile(input.path);
        remaining -= size;
        if (remaining < 0) continue;
        const bytes = Buffer.from(base64, "base64");
        if (bytes.length === size) observed.set(input.path, hash(bytes));
      } catch { signal?.throwIfAborted(); }
    }
  }
  return rows.map(row => row.status === "equal" && row.sources.some(input => observed.get(input.path) !== input.sha256)
    ? { ...row, status: "changed" as const } : row);
}
