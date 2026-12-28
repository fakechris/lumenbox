/** Stop, where the send button is (INV-2421): the button, the pressed state, and the working line while it ends. */
export const UI_NEXT_STOP: Record<string, readonly [string, string]> = {
  "ui.next.chat.stop": ["停止", "Stop"],
  "ui.next.chat.stopping": ["正在停止…", "Stopping…"],
  "ui.next.chat.stoppingStep": ["正在停止…等“{step}”这一步结束", "Stopping… waiting for “{step}” to finish"],
  "ui.next.chat.stopHint": ["停止{name}当前的操作（Esc）。后台命令和已派出的任务会继续运行。停止后会处理排队中的消息。", "Stop what {name} is doing (Esc). Background commands and work it delegated keep running; what you sent while it was busy is read next."],
};
