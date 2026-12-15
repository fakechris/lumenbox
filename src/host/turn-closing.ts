/**
 * Two things a turn says or decides as it closes, kept out of the turn loop's file.
 *
 * `hadAnswered` (INV-2949): a turn cut after its closing had begun — its answer written, its end not yet on the ledger —
 * used to be continued like any other, which asked the model again and sent the chat the answer twice in one reply. The
 * turn ledger now records the closing as it begins (resume.ts `ending`), the continuation carries how it was ending, and a
 * turn that was ending `done` goes straight back to its closing: the steps that had not run yet run, and nothing is asked.
 */
import type { ResumeMarker } from "./resume.ts";

export const hadAnswered = (resume: ResumeMarker | undefined): boolean => resume?.continues === true && resume.ended === "done";

/** What a turn says when a tool its request needs is not there: the work is kept, the rest of the round is not run. */
export function toolUnavailableNote(chinese: boolean, capability: string, repeatedRefusal = false): string {
  if (repeatedRefusal) return chinese
    ? `当前请求已暂停。本轮重复请求未提供的工具（如 ${capability}），没有执行任何操作。可指定其他方法或恢复工具后继续。`
    : `This request is paused. This round repeated requests for unavailable tools including ${capability}. Nothing ran in this round. Suggest an alternative or restore the tool and continue.`;
  return chinese
    ? `当前请求暂时无法继续：需要的 ${capability} 工具不可用。请恢复这台电脑的连接或工具权限后重试。当前工作已保留，未执行本轮剩余操作。`
    : `This request is waiting: the required ${capability} tool is unavailable. Restore the computer connection or tool permission and retry. The current work is retained; remaining calls were not executed.`;
}
