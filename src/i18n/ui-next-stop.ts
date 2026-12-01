/** Stop, where the send button is (INV-2421): the button, the pressed state, and the working line while it ends. */
export const UI_NEXT_STOP: Record<string, readonly [string, string]> = {
  "ui.next.chat.stop": ["停止", "Stop"],
  "ui.next.chat.stopping": ["正在停止…", "Stopping…"],
  "ui.next.chat.stoppingStep": ["正在停止…等“{step}”这一步结束", "Stopping… waiting for “{step}” to finish"],
  "ui.next.chat.stopHint": ["停止{name}正在做的事（Esc）。它在后台跑的命令和委派出去的工作不会停；它忙时你发的话，停下后它会接着读。", "Stop what {name} is doing (Esc). Background commands and work it delegated keep running; what you sent while it was busy is read next."],
};
