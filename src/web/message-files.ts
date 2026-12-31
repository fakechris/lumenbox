import MarkdownIt from "markdown-it";
import type { Task } from "../host/tasks.ts";
import { conversationOfTask } from "../host/goal-mode.ts";
import type { DisplayEntry } from "./transcript.ts";

const markdown = new MarkdownIt({ html: false });
const rootedPath = /^\/[^/\\]/;
type Delivery = { task: string; id: string; name: string; turn?: string; at: string; visible: boolean };

/** Index the whole conversation, not the page of messages. Never consult the current sandbox or guess by basename. */
export function messageFiles(tasks: Iterable<Task>, agent: string, conversation: string, visible: (task: Task) => boolean) {
  const paths = new Map<string, Delivery[]>();
  for (const task of tasks) {
    if (!task.deliverables?.length || conversationOfTask(task) !== conversation) continue;
    for (const item of task.deliverables) {
      if (item.by !== agent) continue;
      const matches = paths.get(item.path) ?? [];
      matches.push({ task: task.id, id: item.id, name: item.name, turn: item.run ?? task.delivery?.deliveredTurn, at: item.at, visible: visible(task) });
      paths.set(item.path, matches);
    }
  }
  return (entry: DisplayEntry) => {
    const references = new Map<string, Delivery>();
    if (paths.size && entry.kind === "text" && entry.role === "assistant" && entry.text.includes("]")) {
      for (const block of markdown.parse(entry.text, {})) {
        for (const token of block.children ?? []) {
          const href = token.type === "link_open" ? token.attrGet("href") : null;
          if (typeof href !== "string" || !rootedPath.test(href)) continue;
          let path: string;
          try { path = decodeURIComponent(href); } catch { continue; }
          const matches = paths.get(path);
          if (!matches) continue;
          const sameTurn = matches.filter(file => file.turn && file.turn === entry.turnId);
          const candidates = sameTurn.length ? sameTurn : matches.filter(file => entry.at && Date.parse(file.at) <= Date.parse(entry.at));
          if (candidates.length === 1 && candidates[0]!.visible) references.set(href, candidates[0]!);
        }
      }
    }
    return [...references].map(([href, { task, id, name }]) => ({ href, task, id, name }));
  };
}
