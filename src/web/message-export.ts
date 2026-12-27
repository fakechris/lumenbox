import { agentboxHome } from "../config.ts";
import { exportRedaction } from "./task-export-policy.ts";
import { messagesOf } from "./client-api/conversations.ts";
import type { DisplayEntry } from "./transcript.ts";

/** Only settled speech. Never draw the page, attachments, sender metadata or hidden steps. */
export function exportMessages(thread: string, epoch: number, entries: readonly DisplayEntry[], ids?: readonly string[]) {
  const selected = ids && new Set(ids);
  if (selected && (!selected.size || selected.size > 50 || selected.size !== ids?.length)) return;
  const redact = exportRedaction(agentboxHome());
  const items = [];
  for (const { message } of messagesOf(thread, epoch, entries, "en")) {
    const { id, kind, text, aside } = message;
    if (typeof id !== "string" || (selected && !selected.has(id))) continue;
    if ((kind !== "person" && kind !== "agent") || aside || typeof text !== "string" || !text.trim()) continue;
    const safe = redact.text(text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "•••"))
      .replace(/\b(?:lbx[a-z]_|lmbx_)[\w-]+/gi, "•••")
      .replace(/[\w.+-]{1,128}@[\w.-]+\.[a-z]{2,}/gi, "•••")
      .replace(/\b(?:password|passwd|token|secret|authorization|api[_-]?key)["']?\s*[:=]\s*[^\n]+/gi, "•••");
    items.push({ id, kind, text: safe });
  }
  if (selected && items.length !== selected.size) return;
  return { items };
}
