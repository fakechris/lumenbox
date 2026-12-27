/** The two network-failure sentences (INV-2824, INV-2826). Kept out of ui-next.ts, which is at its line limit. */
export const UI_FAILURE: Record<string, readonly [string, string]> = {
  "ui.next.chat.ended.connection": ["这次没连上模型，回复没有写成。过一会儿把这句话再发一次。", "The model didn't connect, so no reply was written. Send this again in a moment."],
  "ui.next.chat.ended.auth": ["模型认证失败。请在设置中检查模型和服务凭据。", "Model authentication failed. Check the model and provider credentials in Settings."],
  "ui.next.chat.ended.failed": ["这一轮没有写完。", "This turn did not finish."],
  "ui.next.chat.ended.detail": ["原因", "What happened"],
  "ui.next.box.network": ["这台沙盒连不上。", "This sandbox isn't answering."],
};
