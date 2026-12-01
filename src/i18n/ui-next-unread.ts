/** A message the agent has not taken in yet (INV-2386): what its bubble says until a turn takes it, and if the queue let it go. */
export const UI_NEXT_UNREAD: Record<string, readonly [string, string]> = {
  "ui.next.chat.notReadYet": ["还没读到", "Not read yet"],
  "ui.next.chat.notReadYetBusy": ["还没读到 · 等{name}做完这一步再看", "Not read yet · {name} will read it after this step"],
  "ui.next.chat.sendNow": ["立即发送", "Send now"],
  "ui.next.chat.sendAllNow": ["立即发送全部", "Send all now"],
  "ui.next.chat.sendNowHint": ["立即发送（{shortcut}）", "Send now ({shortcut})"],
  "ui.next.chat.placeholderBusy": ["输入下一项按 Enter 排队，或按{shortcut}立即插队引导{name}…", "Press Enter to queue next, or {shortcut} to guide {name} now…"],
  "ui.next.chat.readMore": ["展开全文", "Read more"],
  "ui.next.chat.readLess": ["收起", "Show less"],
  "ui.next.card.allowMore": ["更多允许范围", "More allow options"],
  "ui.next.chat.interrupting": ["正在打断…", "Interrupting…"],
  "ui.next.chat.interruptingStep": ["等{name}完成「{step}」…", "Waiting for {name} to finish {step}…"],
  "ui.next.chat.notDelivered": ["{name}没有收到这条", "{name} did not get this"],
  "ui.next.chat.jumpLatest": ["↓ 最新消息", "↓ Latest"],
  "ui.next.chat.jumpNew": ["↓ {n}条新消息", "↓ {n} new"],
  "ui.next.chat.jumpNewOne": ["↓ 1条新消息", "↓ 1 new"],
  "ui.next.chat.jumpBack": ["↑ 回到刚才位置", "↑ Back where you were"],
};
