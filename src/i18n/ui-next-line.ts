/**
 * The fixed words of a row's one line, where the member wrote nothing (INV-1926): where the work
 * stands, said the way a person says it, and where it is stuck. The work panel keeps its fuller
 * account in `ui.wr.*`.
 */
export const UI_NEXT_LINE: Record<string, readonly [string, string]> = {
  "ui.next.chat.ended.budget-check": ["达到单轮上限，进度已保存", "Turn limit reached; progress saved"],
  "ui.next.act.resumeTask": ["继续任务", "Resume task"],
  "ui.next.panel.resumeTask": ["从保存的进度继续，不会新建任务。", "Continue from saved progress without starting a new task."],
  "ui.next.state.paused": ["已暂停", "Paused"],
  "ui.next.line.answer": ["等你回答", "Waiting for your answer"],
  "ui.next.line.await.approval": ["等你允许它做一步操作", "Waiting for you to allow a step"],
  "ui.next.line.await.handoff": ["等你把桌面交还给它", "Waiting for you to hand the desktop back"],
  "ui.next.line.await.handover": ["等你把桌面交还给它", "Waiting for you to hand the desktop back"], // the ledger's own kind for a desktop handed over (INV-2880)
  "ui.next.line.await.credentials": ["等你补上它需要的凭据", "Waiting for you to give it the credentials it needs"],
  "ui.next.line.await.spend-limit": ["到了花费上限，等你决定", "At its spending limit; waiting for you"],
  "ui.next.line.await.provider-resting": ["模型服务暂时不可用，稍后会接着做", "The model service is resting; it carries on later"],
  "ui.next.line.await.outbox": ["写好了一条要发出的消息，等你确认", "Drafted something to send; waiting for you to confirm"],
  "ui.next.line.await.close-proposal": ["提议结束一项工作，等你表态", "Proposes closing a piece of work; waiting for your word"],
  "ui.next.line.await.routine-paused": ["它的定时任务被暂停了，等你恢复", "Its routine is paused; waiting for you to resume it"],
  "ui.next.line.await.other": ["等你", "Waiting for you"],
  "ui.next.line.waiting-on": ["在等{name}", "Waiting on {name}"],
  "ui.next.line.waiting-on-other": ["在等其他人", "Waiting on someone else"],
  "ui.next.line.waiting-for-response": ["等待处理", "Waiting for a response"],
  // The work view's section for work that needs a person who is not the one looking (INV-2773): never under "Waiting on you".
  "ui.next.group.others": ["不在等你", "Not waiting on you"],
  "ui.next.line.reason.proposal": ["等你同意后才开始", "Starts once you agree to it"],
  "ui.next.line.reason.queued": ["排着队，还没开始", "Queued, not started yet"],
  "ui.next.line.reason.working": ["正在做", "Working on it"],
  "ui.next.line.reason.checking": ["已交付，等检查", "Delivered, waiting for a check"],
  "ui.next.line.reason.review": ["已交付，等你确认", "Delivered, waiting for you to confirm"],
  "ui.next.line.reason.needs": ["等你回答或确认", "Waiting for you to answer or confirm"],
  "ui.next.line.reason.waiting": ["停着，等它要的东西到了再做", "Paused until what it waits for arrives"],
  "ui.next.line.reason.historicalWaiting": ["很久没有动静，可能已经不在做了", "Nothing has moved for a long time; it may have stopped"],
  "ui.next.line.blocker.queue": ["排着队，还没开始", "Queued, not started yet"],
  "ui.next.line.blocker.interrupted": ["做到一半断了，要接着做", "Cut off halfway; it needs picking up again"],
  "ui.next.line.blocker.focus": ["先放着，它在忙另一件事", "Set aside while it does something else"],
  "ui.next.line.blocker.capability": ["卡住了：缺少要用的工具或环境", "Stuck: a tool or setup it needs is missing"],
  "ui.next.line.blocker.confirmation": ["等你确认", "Waiting for you to confirm"],
  "ui.next.line.blocker.dependency": ["等另一件工作的结果", "Waiting on another piece of work"],
  "ui.next.state.handoff": ["未安排续跑", "Continuation not scheduled"],
  "ui.next.line.blocker.handoff": ["未安排续跑。如果这仍是当前请求，在原对话单独发送「继续」即可接着做。", "No continuation was scheduled. If this is still the current request, send “continue” by itself in the original chat."],
  "ui.next.line.blocker.scheduled": ["已登记任务复查时间", "Waiting for the registered task date"],
  "ui.next.line.blocker.plan": ["计划里还有步骤没做完", "Steps of its plan are still left"],
  "ui.next.line.blocker.execution": ["这一轮未完成", "This turn did not finish the work"],
  "ui.next.line.blocker.empty_output": ["本轮已结束。请再问一次。", "This turn ended. Ask again."],
  "ui.next.line.blocker.failed": ["出错停下了，打开看是哪一步", "Stopped on an error; open it to see where"],
  "ui.next.line.blocker.model_auth_rejected": ["模型供应商拒绝了凭据", "The model provider rejected the credentials"],
  // The starter team's roles (orchestrator.ts STARTER_TEAM), as a person reads them; a role a person wrote is shown as written.
  "ui.role.coordinator": ["协调员", "coordinator"],
  "ui.role.researcher": ["研究员", "researcher"],
  "ui.role.operator": ["操作员", "operator"],
  "ui.role.reviewer": ["审核员", "reviewer"],
};
