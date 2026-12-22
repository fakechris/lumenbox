/** A routine whose windows keep being skipped (INV-2646), as its row says it: how many and since when, then what is in the way and what ends it. */
export const UI_NEXT_STALL: Record<string, readonly [string, string]> = {
  "ui.next.stall.title": ["定时任务「{name}」没有在运行：已跳过{n}个窗口，第一个在{since}", "Routine {name} is not running: {n} window(s) skipped, the first {since}"],
  "ui.next.stall.member_paused": ["{agent}被暂停了{by}。恢复{agent}后，它在下一个窗口照常运行。", "{agent} is paused{by}. Resume {agent} and it runs at its next window."],
  "ui.next.stall.member_busy": ["{agent}在这个任务的对话里还在等{card}。回答它或者停止它，定时任务在下一个窗口照常运行。", "{agent} is waiting on {card} in the routine's chat. Answer it or stop it, and the routine runs at its next window."],
  "ui.next.stall.overlap_in_flight": ["它上一次运行还没有结束。如果那次运行卡住了，请停止它；它结束后的下一个窗口照常运行。", "Its previous run has not finished. Stop that run if it is stuck; it runs again at the first window after it ends."],
  "ui.next.stall.host_down": ["LumenBox 当时没有在运行。不需要做什么：它在下一个窗口照常运行。", "The host was not running. Nothing to do: it runs at its next window."],
  "ui.next.stall.idle_owner": ["已经很久没有人给这个沙盒的智能体发消息。有人再发消息时它会自动恢复，在“定时任务”里开启它也可以；在它的文件里写 when_idle: run，没有人发消息时它也照常运行。", "Nobody has written to this sandbox's agents for a while. It resumes when someone writes again, or when you turn it on in Automation; when_idle: run in its file keeps it running with nobody writing."],
  "ui.next.stall.runner_unavailable": ["没有可以运行它的智能体：定时任务只能由默认智能体，或者写它的那个智能体来运行。让它指定的智能体重新保存一次这个任务，或者在“定时任务”里暂停它。", "No agent may run it: a routine runs as the default agent or as the agent that wrote it. Have the agent it names save the routine again, or pause it in Automation."],
  "ui.next.stall.held": ["已被暂停：{reason}。处理好原因后，在“定时任务”里重新开启它。", "Paused: {reason}. Fix the cause, then turn it on again in Automation."],
  "ui.next.stall.other": ["{reason}", "{reason}"],
  "ui.next.stall.by": ["（由{by}暂停）", " by {by}"],
  "ui.next.stall.earlier": ["更早的一个请求", "an earlier request"],
  "ui.next.stall.itsAgent": ["它的智能体", "its agent"],
};
