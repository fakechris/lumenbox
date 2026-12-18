import { TURN_FAILED_LEAD } from "./transient.ts";

/** A failed-turn note is the host's, even if the record forgot `host`. It is not delivered as the agent's reply. */
const isDeliveredReply = (entry: { host?: true; text?: string }): boolean => entry.host !== true && !entry.text?.startsWith(TURN_FAILED_LEAD);

/** Select a reply by causal identity, never by when a queued request arrived. */
export function replyForMessage(entries: readonly unknown[], messageId: string, saidIn?: (turnId: string) => readonly { kind: string; text: string }[], channel?: { publicUrl: string | undefined }): string {
  const records = entries as readonly { role?: string; kind?: string; text?: string; turnId?: string; causedBy?: readonly string[]; host?: true }[];
  const turns = new Set(records.filter(entry => entry.role === "user" && entry.causedBy?.includes(messageId) && entry.turnId !== undefined).map(entry => entry.turnId));
  // What the host recorded the agent saying in those turns, where it did (INV-1845): one record for the chat and the page.
  const said = saidIn === undefined ? [] : [...turns].flatMap(turn => turn === undefined ? [] : saidIn(turn));
  const prose = said.filter(row => row.kind === "reply").map(row => row.text);
  // A host-authored line (the empty-output note, INV-775) is for the record, not a reply.
  const reply = prose.length ? prose : records.filter(entry => entry.role === "assistant" && entry.kind === undefined && isDeliveredReply(entry) && entry.turnId !== undefined && turns.has(entry.turnId) && entry.text)
    .map(entry => entry.text!);
  const previews = channel ? said.filter(row => row.kind === "skill-preview").map(row => channelPreview(row.text, channel.publicUrl)) : [];
  return [...new Set(previews), ...reply].join("\n\n");
}

function channelPreview(text: string, publicUrl: string | undefined): string {
  const path = /\]\((\/\?[^)]+)\)$/.exec(text)?.[1];
  if (path && publicUrl) {
    try {
      const base = new URL(publicUrl);
      if (["https:", "http:"].includes(base.protocol) && !base.username && !base.password) {
        const href = new URL(path, base.origin).href;
        return text.replace(path, href);
      }
    } catch { /* No usable public URL. */ }
  }
  return text.startsWith("[查看") ? "草稿已准备好。此渠道没有可用的预览地址，请在网页对话中打开预览。" :
    "The draft is ready. No preview address is available for this channel; open the preview in the web conversation.";
}

/**
 * Whether the turn a message opened ended in deliberate silence — `NothingToSay` was called — and
 * why (INV-775). Selected by the same causal identity as `replyForMessage`, so a queued neighbour's
 * silence is never mistaken for this message's (INV-801).
 */
export function silenceForMessage(entries: readonly unknown[], messageId: string): { silent: { reason: string } } | undefined {
  const records = entries as readonly { role?: string; kind?: string; turnId?: string; causedBy?: readonly string[]; silent?: { reason: string } }[];
  const turns = new Set(records.filter(entry => entry.role === "user" && entry.causedBy?.includes(messageId) && entry.turnId !== undefined).map(entry => entry.turnId));
  const entry = records.find(entry => entry.silent !== undefined && entry.turnId !== undefined && turns.has(entry.turnId));
  return entry?.silent === undefined ? undefined : { silent: entry.silent };
}

/**
 * The agent's own prose since a transcript position — what an extractor reasons over, and what a
 * chat channel sends back as the reply. A host-authored line (the empty-output note, INV-775) is
 * for the record, not a reply.
 */
export function replyAfter(entries: readonly unknown[], from: number): string {
  return (entries as readonly { role?: string; text?: string; kind?: string; host?: true }[])
    .slice(from)
    .filter(entry => entry.role === "assistant" && entry.kind === undefined && isDeliveredReply(entry) && entry.text)
    .map(entry => entry.text as string)
    .join("\n\n");
}

/** Whether the turn since a transcript position ended by calling `NothingToSay` (INV-775), and why. */
export function silenceAfter(entries: readonly unknown[], from: number): { silent: { reason: string } } | undefined {
  const records = entries as readonly { silent?: { reason: string } }[];
  for (let i = records.length - 1; i >= from; i -= 1) {
    const silent = records[i]?.silent;
    if (silent !== undefined) return { silent };
  }
  return undefined;
}
