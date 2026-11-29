/** Settings → Team, when the audit files cannot be written (INV-2337, docs/111 §3): why, what waits, what a restart lost. */
export const UI_AUDIT: Record<string, readonly [string, string]> = {
  "ui.next.team.ledger.title": ["审计记录写不进去", "The audit record cannot be written"],
  "ui.next.team.ledger.failing": ["原因：{reason}。{n}条记录等待补写。收回权限的操作照样生效；给出权限的操作在能写入之前会被拒绝。", "Because {reason}. {n} line(s) wait to be written. Taking access away still works; giving access is refused until it can be written."],
  "ui.next.team.ledger.lost": ["上次重启前有{n}条审计记录没来得及写下，已经丢失；这件事本身已记入审计记录。", "{n} audit line(s) were never written before the last restart and are lost; that itself is on the record."],
  "ui.next.team.ledger.reason.ENOSPC": ["磁盘已满", "the disk is full"],
  "ui.next.team.ledger.reason.EROFS": ["磁盘是只读的", "the disk is read-only"],
  "ui.next.team.ledger.reason.EACCES": ["没有写入权限", "the server may not write there"],
  "ui.next.team.ledger.reason.EIO": ["磁盘读写出错", "the disk reports an error"],
  "ui.next.team.ledger.reason.other": ["无法写入", "it cannot be written"],
};
