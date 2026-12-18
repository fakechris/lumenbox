/**
 * The records nobody asked for (INV-2676): the filter of "All work" that lists what LumenBox and the agents opened
 * themselves, and a piece of work's background runs, on its panel and back from the run to the work.
 */
export const UI_NEXT_SYSTEM_WORK: Record<string, readonly [string, string]> = {
  "ui.next.work.system": ["系统的工作", "System work"],
  "ui.next.work.systemHint": ["LumenBox 和智能体自己开的记录，不是谁交代的。默认只列还没结束的；占住对话的那一条，在这里打开并停止。", "Records LumenBox and the agents opened themselves; nobody asked for them. Only unfinished ones are listed; one that holds a conversation is opened and stopped here."],
  "ui.next.work.systemEmpty": ["系统自己开的记录里，没有还没结束的。", "Nothing the system opened is unfinished."],
  "ui.next.work.systemEnded": ["也列出已结束的", "Show finished ones too"],
  "ui.next.work.systemOpenOnly": ["只列未结束的", "Unfinished only"],
  "ui.next.inbox.holds": ["和{agent}的一个对话在等这条记录，它不是谁交代的；那里的定时任务都被跳过。打开它，可以停止。", "A conversation with {agent} is waiting behind this record, which nobody asked for; routines there are skipped. Open it to stop it."],
  "ui.next.panel.forks": ["后台子任务（{n}）", "Background runs ({n})"],
  "ui.next.fork.ofWork": ["属于工作「{work}」，去看", "Part of “{work}” — open it"],
  "ui.next.fork.step.spawned": ["已派出", "Sent out"],
  "ui.next.fork.step.started": ["已开始", "Started"],
  "ui.next.fork.step.waiting": ["在等确认", "Waiting for approval"],
  "ui.next.fork.step.resumed": ["已继续", "Resumed"],
  "ui.next.fork.step.steered": ["已收到纠偏", "Given guidance"],
  "ui.next.fork.step.cancelled": ["已停止", "Stopped"],
  "ui.next.fork.step.fenced": ["有一步被拦截", "A step was refused"],
  "ui.next.fork.step.reported": ["已交回结果", "Reported back"],
  "ui.next.fork.step.merged": ["结果已并入主对话", "Result taken into the conversation"],
  "ui.next.fork.step.dropped": ["重启时中断", "Interrupted by a restart"],
  "ui.next.panel.stopAdminOnly": ["这是系统自己开的工作，只有管理员能停止它。", "The system opened this work itself; only an administrator can stop it."],
  // A problem row on the System page, in words a person reads (INV-3241).
  "ui.next.system.handedHost": ["已转为需要人处理", "passed on for a person to handle"],
  "ui.next.system.why.unreported": ["运行结束时没有说明结果", "The run ended without saying what happened"],
  "ui.next.system.why.service": ["服务返回了错误（{code}）", "The service answered with an error ({code})"],
  "ui.next.system.why.serviceBare": ["服务返回了错误", "The service answered with an error"],
  "ui.next.system.why.detail": ["错误原文", "The error as returned"],
  "ui.next.manage.promoteWhat": ["组织里的人和智能体应该从这件工作里知道什么？用一句话写下来。", "What should people and agents in the organisation know from this work? Write it in one sentence."],
  "ui.next.manage.promoteHint": ["例如：供应商 A 的对账单每月 5 日之后才出，之前查不到。", "For example: supplier A's statement is out after the 5th of each month, not before."],
  "ui.next.manage.promoteRests": ["依据：这件工作「{title}」。", "It rests on this work, “{title}”."],
  "ui.next.manage.promoteRestsFiles": ["依据：这件工作「{title}」和它交付的{n}个文件。", "It rests on this work, “{title}”, and the {n} file(s) it delivered."],
  "ui.next.manage.promoteThen": ["提交后由管理员审阅；通过之前没有人会读到它。", "An admin reviews it; nobody reads it before that."],
  "ui.next.manage.promoteSend": ["提交审阅", "Send for review"],
};
