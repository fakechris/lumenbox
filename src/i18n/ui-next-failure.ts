/** Failure notices (INV-2824, INV-2826). Kept out of ui-next.ts, which is at its line limit. */
export const UI_FAILURE: Record<string, readonly [string, string]> = {
  "ui.next.boxset.result.current": ["无需更新", "No update needed"],
  "ui.next.boxset.result.updated": ["已更新", "Updated"],
  "ui.next.boxset.result.waiting": ["有任务正在运行，未更新。请在空闲时重试。", "Work was in progress. Try again when idle."],
  "ui.next.boxset.result.rolled_back": ["更新未成功，已恢复旧版本", "Update unsuccessful. Restored the previous version."],
  "ui.next.boxset.result.failed": ["更新失败，请查看详情", "Update failed. See details."],
  "ui.next.boxset.result.reset": ["已重置沙盒，工作区和配置已清空", "Sandbox reset. Workspace and settings cleared."],
  "ui.next.boxset.result.details": ["查看更新详情", "Update details"],
  "ui.request.offline": ["无法连接到服务。请检查网络和服务状态。", "Could not connect. Check the network and service status."],
  "ui.request.unreadable": ["无法读取服务返回的内容。请刷新页面，确认操作结果。", "Could not read the response. Refresh the page to check the result."],
  "ui.next.chat.ended.empty": ["未能生成回复。请重试。", "No reply was generated. Please try again."],
  "ui.next.chat.ended.connection": ["这次没连上模型，回复没有写成。过一会儿把这句话再发一次。", "The model didn't connect, so no reply was written. Send this again in a moment."],
  "ui.next.chat.ended.auth": ["模型认证失败。请在设置中检查模型和服务凭据。", "Model authentication failed. Check the model and provider credentials in Settings."],
  "ui.next.chat.ended.failed": ["这一轮没有写完。", "This turn did not finish."],
  "ui.next.chat.ended.detail": ["原因", "What happened"],
  "ui.next.box.network": ["这台沙盒连不上。", "This sandbox isn't answering."],
};
