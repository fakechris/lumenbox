/** Routine outbound interception & rerun controls on the rebuilt page (INV-2960). Kept out of ui-next.ts, which is at its line limit. */

export const UI_NEXT_ROUTINE_OUTBOUND: Record<string, readonly [zh: string, en: string]> = {
  "ui.next.act.approveAndGrantRoutine": ["批准并长期授权当前版本", "Approve & grant current version"],
  "ui.next.act.rerunMissed": ["重跑欠账窗口", "Rerun missed window"],
  "ui.next.outbox.routine.no_grant": ["例行任务「{slug}」（版本{hash}）尚无外部发送授权，已拦截至待发箱。", "Routine {slug} (version {hash}) has no outbound grant; parked in Outbox."],
  "ui.next.outbox.routine.hash_mismatch": ["例行任务「{slug}」已变更至版本{hash}，原有授权已失效，需重新授权。", "Routine {slug} changed to version {hash}; previous grant no longer matches."],
  "ui.next.outbox.routine.target_not_declared": ["例行任务「{slug}」未在 SKILL.md 声明此目标，仅支持本次批准或拒绝。", "Routine {slug} did not declare this target in SKILL.md; approve once or reject."],
  "ui.next.outbox.routine.policy_ask": ["例行任务「{slug}」（版本{hash}）命中确认策略，已拦截至待发箱。", "Routine {slug} (version {hash}) requires confirmation; parked in Outbox."],
  "ui.next.done.approvedAndGranted": ["已批准并授权当前版本", "Approved and granted for current version"],
  "ui.next.done.reran": ["已触发重跑", "Rerun started"],
};
