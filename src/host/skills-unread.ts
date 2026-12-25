/**
 * What of a box's skills could not be loaded, and why (INV-3579).
 *
 * A skill or routine whose file cannot be read is on no list, so the pages say which ones are missing and the exception
 * list holds one entry per box while any is. Three things are told apart: a file or folder the box refuses to read, a file
 * that was read and is not usable, and a box that did not answer. The last says nothing about any file: the box's own
 * entry covers it, and what was known before stands until the box answers.
 */

import type { ExceptionLedger } from "./exceptions.ts";

export interface UnreadSkill {
  /** The skill's folder name; absent when it is the whole folder of skills that is refused. */
  slug?: string;
  path: string;
  why: "refused" | "invalid";
  /** What is wrong with a file that was read, in the loader's words. */
  detail?: string;
}

/** The box said the path is not there. A read that failed for any other reason is not that. */
export function isMissingPathError(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /\bENOENT\b|no such (?:file or )?directory/i.test(msg);
}

export const readRefused = (error: unknown): boolean => /\b(?:EACCES|EPERM)\b/.test(String(error));

/** The box was not there to ask (box/client.ts, `unreachable`): an answer about no file. */
export const boxGone = (error: unknown): boolean => (error as { kind?: unknown } | undefined)?.kind === "unreachable";

/** The subject of the entry, by box; the page words the entry by it (next-system-ui.ts). */
export const UNREAD_SUBJECT = "Skills not read · ";

const NAMES_MAX = 180;

function nameList(rows: readonly UnreadSkill[]): string {
  const names = [...new Set(rows.map(row => row.slug ?? row.path))].sort();
  let kept = "";
  for (const [at, name] of names.entries()) {
    if (kept !== "" && kept.length + name.length > NAMES_MAX) return `${kept} +${names.length - at}`;
    kept += (kept === "" ? "" : ", ") + name;
  }
  return kept;
}

/** The names an entry lists: they follow the last colon of its reason, so the page can say the rest in the reader's language. */
export const unreadNames = (reason: string): string => reason.slice(reason.lastIndexOf(": ") + 2);

/**
 * Keeps the box's one entry in step with what was read. `unread` undefined is a box that has not answered, which neither
 * opens nor closes it. A file that was read and is not usable is a mistake in a draft as often as not, so it counts only
 * for a routine the host has run or been told about; the page lists every one.
 */
export class UnreadNotes {
  /** What was last said of each box, so a tick that finds the same reads no ledger. */
  private readonly told = new Map<string, string>();

  constructor(private readonly ledger: () => ExceptionLedger, private readonly isRoutine: (slug: string, boxId: string) => boolean) {}

  note(boxId: string, unread: readonly UnreadSkill[] | undefined): void {
    if (unread === undefined) return;
    try {
      const rows = unread.filter(row => row.why === "refused" || (row.slug !== undefined && this.isRoutine(row.slug, boxId)));
      const reason = rows.length === 0 ? "" : `These could not be read, so agents cannot use them and their timers do not run: ${nameList(rows)}`;
      if (this.told.get(boxId) === reason) return;
      const ledger = this.ledger(), subject = UNREAD_SUBJECT + boxId;
      const last = ledger.list().find(entry => entry.kind === "box" && entry.subject === subject);
      const open = last !== undefined && last.resolvedAt === undefined;
      if (reason === "") {
        if (open) ledger.succeeded({ kind: "box", subject });
      } else if (last?.reason !== reason || last.resolution === "succeeded") { // still open, or dismissed as it stands: said already
        ledger.failed({ kind: "box", subject, reason, notice: true, ...(open ? { again: true as const } : {}) });
      }
      this.told.set(boxId, reason);
    } catch (failure) {
      console.error(`[exceptions] ${failure instanceof Error ? failure.message : String(failure)}`); // bookkeeping never stops a routine
    }
  }
}
