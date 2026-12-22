/** What a chat says about a task's mandate (INV-1457): the refusal a person reads. */

/** What a person is told when a task's mandate no longer holds (INV-1457). */
export function reauthorisationNeeded(taskId: string, mandate: { status: string; reasons?: readonly string[] }): string {
  if (mandate.status === "withdrawn") return `任务 ${taskId} 已被叫停，不再接收追加或恢复；如需继续，请发起新请求。`;
  const why = (mandate.reasons ?? []).map(reason => REAUTH_REASONS[reason] ?? reason).join("；");
  return `任务 ${taskId} 需要重新授权：${why}。权限恢复后可继续，或叫停它。`;
}
const REAUTH_REASONS: Record<string, string> = {
  "requester-cannot-drive": "发起它的人现在没有在这里指挥工作的权限",
};
