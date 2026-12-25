/** The recap under a quiet conversation (docs/137), and the switch that turns it off. */
export const UI_NEXT_RECAP: Record<string, readonly [string, string]> = {
  "ui.next.recap.title": ["回顾", "Recap"],
  "ui.next.recap.tasks": ["已结束的定时任务", "Scheduled tasks that ended"],
  "ui.next.recap.count": ["{n}次运行", "{n} runs"],
  "ui.next.recap.wrong": ["{n}次没有报告完成", "{n} not reported done"],
  "ui.next.recap.toChat": ["已发到聊天", "Sent to its chat"],
  "ui.next.recap.more": ["还有{n}个", "And {n} more"],
  "ui.next.recap.setting": ["回来时的回顾", "Recap when you come back"],
  "ui.next.recap.settingNote": ["隔一阵再打开和智能体的对话，用一两句话说明事情到了哪一步，并列出这段时间结束、还没告诉你的定时任务。每写一次会调用一次模型，用量很小；没有新内容时不写。", "When you open an agent's conversation after a while, one or two sentences say where things stand, with the scheduled tasks that ended without your being told. Each one written is one small model call; nothing is written when nothing is new."],
  "ui.next.recap.settingOn": ["显示回顾", "Show recaps"],
};
