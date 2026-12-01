import { askCheckpoints } from "../host/person-ask.ts";
/** A Tell is visible when delivered, even while another tool in its batch is still running.
 * The heard ledger is its durable authority; tool results may not exist until much later.
 */
import type { SaidRow } from "../agents/heard-record.ts";
import type { DisplayEntry } from "./transcript.ts";
export function withTold(display: DisplayEntry[], raw: readonly unknown[], saidOf: (turn: string) => readonly SaidRow[]): DisplayEntry[] {
  const turns = new Set(raw.map(row => (row as { turnId?: string })?.turnId).filter((id): id is string => !!id));
  for (const turn of turns) {
    const rows = saidOf(turn).filter(row => row.kind === "told");
    if (!rows.length) continue;
    const legacy = display.map((entry, index) => entry.kind === "text" && entry.told && entry.turnId === turn ? index : -1).filter(index => index >= 0);
    let replaced = 0;
    const prior = display.find(entry => entry.kind === "text" && entry.turnId === turn);
    const background = prior?.background === true || display.some(entry => entry.kind === "tools" && entry.background === true && entry.tools.some(tool => tool.turnId === turn));
    display = display.filter(entry => !(entry.kind === "text" && entry.told && entry.turnId === turn && replaced++ < rows.length));
    let previous = -1;
    for (const [nth, row] of rows.entries()) {
      const decisions = askCheckpoints(row.text);
      const entry: DisplayEntry = { kind: "text", role: "assistant", told: true, turnId: turn, text: row.text, at: row.at,
        ...(decisions.length ? { decisions } : {}), ...(row.files?.length ? { files: row.files } : {}), ...(background ? { background: true } : {}) };
      const at = display.findIndex(item => "at" in item && typeof item.at === "string" && item.at > row.at);
      const anchor = row.callId ? display.findIndex(item => item.kind === "tools" && item.tools.some(tool => tool.turnId === turn && tool.toolUseId === row.callId)) : -1;
      const position = !row.callId && legacy[nth] !== undefined ? legacy[nth]! : anchor >= 0 ? Math.max(anchor + 1, previous + 1) : Math.max(at < 0 ? display.length : at, previous + 1);
      display.splice(position, 0, entry); previous = position;
    }
  }
  return display;
}
