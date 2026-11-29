/**
 * Settings → Team's notices to an Admin about the installation itself: the audit files cannot be written (INV-2337,
 * docs/111 §3) — why, what waits, what a restart lost — and the home's volume past 85% / 95% full (INV-2338, docs/108 §2.4).
 */
export const UI_AUDIT: Record<string, readonly [string, string]> = {
  "ui.next.team.ledger.title": ["审计记录写不进去", "The audit record cannot be written"],
  "ui.next.team.ledger.failing": ["原因：{reason}。{n}条记录等待补写。收回权限的操作照样生效；给出权限的操作在能写入之前会被拒绝。", "Because {reason}. {n} line(s) wait to be written. Taking access away still works; giving access is refused until it can be written."],
  "ui.next.team.ledger.lost": ["上次重启前有{n}条审计记录没来得及写下，已经丢失；这件事本身已记入审计记录。", "{n} audit line(s) were never written before the last restart and are lost; that itself is on the record."],
  "ui.next.team.ledger.reason.ENOSPC": ["磁盘已满", "the disk is full"],
  "ui.next.team.ledger.reason.EROFS": ["磁盘是只读的", "the disk is read-only"],
  "ui.next.team.ledger.reason.EACCES": ["没有写入权限", "the server may not write there"],
  "ui.next.team.ledger.reason.EIO": ["磁盘读写出错", "the disk reports an error"],
  "ui.next.team.ledger.reason.other": ["无法写入", "it cannot be written"],
  "ui.next.team.disk.title.warn": ["数据盘快满了", "The data volume is nearly full"],
  "ui.next.team.disk.title.critical": ["数据盘就要写满了", "The data volume is about to fill up"],
  "ui.next.team.disk.use": ["已用{percent}%：用了{used}，剩{free}，共{total}。", "{percent}% used: {used} used, {free} left of {total}."],
  "ui.next.team.disk.warn": ["写满之后，对话、消息和审计记录都写不进去。请给这个安装扩容存储（在 Kubernetes 上是扩大它的 PVC），或清掉不再需要的数据。", "Once it is full, conversations, messages and the audit record can no longer be written. Give this installation more storage (on Kubernetes, grow its PVC) or clear what is no longer needed."],
  "ui.next.team.disk.critical": ["已经超过95%，写入随时会开始失败，请现在就扩容。", "It is past 95%: writes may start failing at any moment. Grow it now."],
  "ui.next.team.disk.largest": ["占用最多的：{list}", "Taking the most space: {list}"],
  "ui.next.team.disk.partial": ["文件太多，只数了一部分，实际占用更大。", "There are too many files to count them all; the real sizes are larger."],
};
