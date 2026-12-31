/** Only an authenticated administrator can report an observed service transition.
 * No caller-supplied recipient, URL, rendered text, or customer records. */
export type RuntimeNotice = {
  incident: number;
  observed: number;
  phase: "opened" | "escalated" | "recovered";
  reason: "queue" | "silent" | "unavailable";
};

export function runtimeNotice(body: Record<string, unknown>, now: number): RuntimeNotice | undefined {
  const { incident, observed, phase, reason } = body;
  if (Object.keys(body).some(k => !["agentId", "incident", "observed", "phase", "reason"].includes(k))) return;
  if (typeof incident !== "number" || typeof observed !== "number" ||
      !Number.isSafeInteger(incident) || !Number.isSafeInteger(observed) || incident <= 0 ||
      incident > observed || observed > now + 60 || now - observed > 7200 ||
      incident % 3600 || observed % 3600) return;
  if (phase !== "opened" && phase !== "escalated" && phase !== "recovered") return;
  if (phase === "opened" ? observed !== incident : observed <= incident) return;
  if (reason !== "queue" && reason !== "silent" && reason !== "unavailable") return;
  return { incident, observed, phase, reason };
}

export function runtimeText(event: RuntimeNotice, zh: boolean) {
  const title = {
    opened: ["数据源异常", "Source incident"],
    escalated: ["数据源异常持续", "Source incident persists"],
    recovered: ["数据源恢复", "Source recovered"],
  }[event.phase][zh ? 0 : 1];
  const reason = {
    queue: ["采集队列告警或积压停滞", "Collector queue alert or stalled backlog"],
    silent: ["全部已批准设备静默", "All approved devices silent"],
    unavailable: ["无法确认采集状态", "Ingestion status unverified"],
  }[event.reason][zh ? 0 : 1];
  const action = event.phase === "recovered" ?
    (zh ? "请复核历史缺口，当前恢复不代表已补齐。" : "Check historical gaps separately.") :
    (zh ? "请检查采集器、入库进度和日志覆盖范围。" : "Check collectors, ingestion progress and log coverage.");
  return [title, reason, new Date(event.observed * 1000).toISOString(), action].join(" · ");
}
