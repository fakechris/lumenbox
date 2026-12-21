/**
 * What a task delivered, read back by the one who asked for it (INV-3289).
 *
 * Agents keep their own contexts: what passes between them is a task, its result and its evidence. So the agent that
 * created a task for another can read what came back, and nothing else of it: not its description (it may hold the
 * task's own credentials), not the other agent's conversation, calls or unfinished files. Who asked is the requester the
 * host wrote when the task was created, from the agent that created it; it is never a name the model supplies. Waiting
 * on a task grants nothing: a dependency is when to start, not what to read. Nothing is recorded to grant the read; it is
 * the task record as it is now, so a restart changes nothing about who may read it or which version they read.
 *
 * A delivered file is the host's copy (task-deliverables.ts), not a path in the other agent's box: asked for, it is put
 * whole in the reader's own box, where its own tools read it with their own rules for long files.
 */
import { workDir } from "./box-paths.ts";
import { deliveredWith } from "./delivery-report.ts";
import { readSnapshot, type TaskDeliverable } from "./task-deliverables.ts";
import type { Task, TaskStore } from "./tasks.ts";
import type { ToolContext, ToolOutcome } from "./tools.ts";

/** Where a file read back from another task is put in the reader's box. */
export const RECEIVED_DIR = "received";

const listed = (item: TaskDeliverable): string => `${item.id} ${item.name} (${item.size} bytes)${item.note !== "" ? ` — ${item.note}` : ""}`;

/**
 * Whether `task` has a result `reader` may read: the task when it has, else what to say instead. One answer for the read
 * and for a file of it, so neither says something the other does not.
 */
function standing(task: Task | undefined, reader: string): { task: Task } | { text: string; isError?: true } {
  // Unknown and not yours answer alike: knowing an id is not a reason to be told anything about it.
  if (task === undefined || task.requester !== reader || task.proposedBy !== undefined)
    return { text: "No result you can read: Tasks result is for a task you created for someone else.", isError: true };
  const head = `${task.id} "${task.title}" — ${task.status}`;
  if (task.status === "dropped") return { text: `${head}. It was let go; nothing it produced counts as its result.` };
  if (task.status === "done" || task.status === "review") return { task };
  // Blocked says why, in its holder's words: that is where it stands. Anything else unfinished says only that it is, so a
  // draft still being worked on is never read as what came back.
  const why = task.status === "blocked" && task.wait?.for === "blocked" ? task.wait : undefined;
  const where = task.status === "blocked" ? "It is blocked" : task.delivery?.submitted ? "A result was submitted and the turn delivering it has not ended" : "It is not finished";
  return { text: `${head}. ${where}; read again when it finishes.${why?.note ? `\nWhy (${why.at}): ${why.note}` : ""}` };
}

/**
 * The result of `id` as its requester may read it, or why not. Pure: what is on the board now. Who delivered it, when, its
 * version, note and evidence are all of one delivery, the newest its holder made: never filled in from an earlier one, and
 * never from whoever accepted it.
 */
export function taskResult(task: Task | undefined, reader: string): { text: string; isError?: true } {
  const may = standing(task, reader);
  if (!("task" in may)) return may;
  task = may.task;
  const delivered = deliveredWith(task), files = task.deliverables ?? [];
  const lines = [
    `${task.id} "${task.title}" — ${task.status}${task.status === "review" ? " (submitted, waiting for its reviewer)" : ""}.`,
    ...(delivered
      ? [`Delivered by ${delivered.by} at ${delivered.at}${delivered.version ? `; evidence version ${delivered.version}` : ""}.`]
      : [task.delivery?.submitted ? "It was submitted, but the submission is older than the history this task keeps; its files are below."
        : "Ended without a delivery from its holder."]),
    delivered?.note ? `Result:\n${delivered.note}` : "No note came with it.",
    ...(delivered?.evidence ? ["Evidence:", ...delivered.evidence.map(line => `- ${line}`)] : []),
    ...(files.length ? [`Files (put one in your box with Tasks result, id ${task.id}, deliverable <file id>):`, ...files.map(item => `- ${listed(item)}`)] : []),
  ];
  return { text: lines.join("\n") };
}

/**
 * Tasks `result`: the read above, and on `deliverable` (a file id, d1, d2, …) the host's copy of that one file put whole in
 * the reader's box, under its id: two files of one name, or two versions of one file, are two files there too.
 */
export async function taskResultTool(board: TaskStore, input: Record<string, unknown>, context: Pick<ToolContext, "agent" | "box" | "boxKind" | "boxWorkDir">): Promise<ToolOutcome> {
  const found = board.get(String(input.id ?? "")), wanted = typeof input.deliverable === "string" ? input.deliverable.trim() : "";
  if (wanted === "") {
    const answer = taskResult(found, context.agent.id);
    const delivery = found && !answer.isError && (found.status === "done" || found.status === "review") && deliveredWith(found);
    return delivery && found ? { ...answer, resultRead: { task: found.id, version: delivery.version } } : answer;
  }
  const may = standing(found, context.agent.id);
  if (!("task" in may)) return { ...may, isError: true };
  const task = may.task;
  const item = task.deliverables?.find(entry => entry.id === wanted);
  if (item === undefined) return { text: `${task.id} has no file with id ${wanted}.\n${taskResult(task, context.agent.id).text}`, isError: true };
  const bytes = board.path === null ? undefined : readSnapshot(board.path, task.id, item);
  if (bytes === undefined) return { text: `The host's copy of ${item.name} on ${task.id} is missing or does not match its digest.`, isError: true };
  if (context.box === undefined) return { text: `There is no box to put ${item.name} in on this turn.`, isError: true };
  const dir = `${workDir({ kind: context.boxKind, workDir: context.boxWorkDir })}/${RECEIVED_DIR}/${task.id}/${item.id}`, path = `${dir}/${item.name}`;
  await context.box.exec(`mkdir -p '${dir.replace(/'/g, `'\\''`)}'`, { actor: "host:task-result" });
  await context.box.uploadFile(path, bytes.toString("base64"));
  return { resultRead: { task: task.id, file: item.id }, text: `${item.id} ${item.name} from ${task.id} (${item.size} bytes, as delivered) is at ${path}.` };
}
