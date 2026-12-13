import type { WorkBrief } from "./work-brief.ts";
import type { Task } from "./tasks.ts";

// A small wire format shared by the composer, chat and CLI. Only exact, leading,
// standalone directives from the person count. Never scan their prose or a tool result.
export const requestControlNames = ["offline", "advice-only", "sign-off", "independent-check", "file-delivery"] as const;
type Control = typeof requestControlNames[number];

export function requestControls(text: string, prior?: Task): { title: string; fields: ConstraintFields } {
  const lines = text.split("\n"), chosen = new Set<Control>();
  let first = 0;
  for (const line of lines) {
    const key = requestControlNames.find(name => line.trim() === `[${name}]`);
    if (!key) break;
    chosen.add(key);
    first++;
  }
  const title = lines.slice(first).find(line => line.trim())?.trim() ?? "";
  if (!chosen.size) return { title, fields: {} };
  const fields = constraintFields(prior, {
    requests: [], explicit: [...chosen], offline: chosen.has("offline"), signOff: chosen.has("sign-off"),
    independent: chosen.has("independent-check"), fileDelivery: chosen.has("file-delivery"), adviceOnly: chosen.has("advice-only"),
  });
  return { title, fields };
}

type ConstraintFields = Pick<Task, "brief" | "level" | "levelBy" | "offline" | "signOff">;

/** Admission, steering and model interpretation all use the same monotonic merge. */
export function constraintFields(task: Task | undefined, incoming: WorkBrief): ConstraintFields {
  const prior = task?.brief;
  const previousFile = incoming.fileDelivery ? task?.deliverables?.at(-1)?.id : prior?.previousFile;
  const explicit = [...new Set([...(prior?.explicit ?? []), ...(incoming.explicit ?? [])])];
  const brief: WorkBrief = {
    requests: [...new Set([...(prior?.requests ?? []), ...incoming.requests])].slice(-64),
    ...(explicit.length ? { explicit } : {}),
    offline: !!(task?.offline || prior?.offline || incoming.offline),
    signOff: !!(task?.signOff || incoming.signOff),
    independent: !!(prior?.independent || incoming.independent),
    fileDelivery: !!(prior?.fileDelivery || incoming.fileDelivery),
    adviceOnly: !!(prior?.adviceOnly || incoming.adviceOnly),
    ...(previousFile ? { previousFile } : {}),
  };
  return { brief,
    ...(brief.offline ? { offline: true } : {}),
    ...(brief.signOff ? { signOff: true } : {}),
    ...(incoming.adviceOnly && (task?.level ?? 4) > 2 ? { level: 2, levelBy: incoming.explicit ? task?.requester ?? "user" : "agent" } : {}),
  };
}
