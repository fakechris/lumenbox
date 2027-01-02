export const UI_NEXT_QUOTE: Record<string, readonly [string, string]> = {
  "ui.next.msg.branch": ["从这里开旁聊", "Branch from here"],
  "ui.next.msg.sidechat": ["旁聊", "Side chat"],
  "ui.next.msg.sideFrom": ["沿用主对话到这条消息为止的文字", "Using main chat text through this message"],
  "ui.next.msg.sideSay": ["在旁聊中追问…", "Ask in this side chat…"],
  "ui.next.msg.sideUsage": [
    "只统计旁聊发起的调用。主对话的历史调用不重复计算，引用文字按本次请求实际报告的输入和缓存用量计入。",
    "Counts calls made in this side chat. Earlier calls stay in the main chat. Quoted text counts toward input and cache usage as reported for each new request.",
  ],
  "ui.next.msg.sideBack": ["返回主对话", "Back to main chat"],
  "ui.next.msg.copyPart": ["复制这一段", "Copy this part"],
  "ui.next.msg.quote": ["引用", "Quote"],
  "ui.next.msg.quotePreview": ["引用预览", "Quote preview"],
  "ui.next.msg.cancelQuote": ["移除引用", "Remove quote"],
};
