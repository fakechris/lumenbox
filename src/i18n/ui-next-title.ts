/**
 * The title of an item under "Needs you" the host composed (INV-2883): one key per `TitleCode` (host/attention.ts), whose English the
 * client API carries as the item's `title`, and one per kind a blank is worded by. A count has a key for one of it (`…One`), as the
 * page's others do; where the glossary (docs/glossary.md) has a word for what the host's English calls a "door" or a "box", the page says
 * the glossary's: the API keeps the host's. The host gives the code and the facts; the page
 * words them here, as it does a routine's stall (`ui.next.stall.title`) and what silence does (`ui.next.ignored.*`).
 */
export const UI_NEXT_TITLE: Record<string, readonly [string, string]> = {
  "ui.next.title.outbox": ["批准或拒绝：{who}的{kind}，发给{where}", "Approve or refuse: {who}'s {kind} to {where}"],
  "ui.next.title.approval": ["允许或拒绝：{who}想要{what}", "Allow or refuse: {who} wants to {what}"],
  "ui.next.title.approval-consent": ["允许或拒绝：{who}需要你同意", "Allow or refuse: {who} needs your consent"],
  "ui.next.title.secret": ["给{who}提供密钥{id}", "Give {who} the secret {id}"],
  "ui.next.title.setting": ["给{who}填写设置项{id}", "Give {who} the setting {id}"],
  "ui.next.title.handover": ["接手桌面：{who}把它的桌面交给了你", "Take over: {who} handed you its desktop"],
  "ui.next.title.handover-reason": ["接手桌面：{who}把它的桌面交给了你（{reason}）", "Take over: {who} handed you its desktop ({reason})"],
  "ui.next.title.credentials": ["给{who}补上它的工作需要的凭据：{title}", "Give {who} the credentials its work needs: {title}"],
  "ui.next.title.chain-paused": ["{who} ↔ {to}：来回{n}轮后暂停，期间没有人参与", "{who} ↔ {to}: paused after {n} turns with no person"],
  "ui.next.title.routine-paused": ["恢复例行任务「{name}」：已暂停，{reason}", "Resume the routine {name}: paused, {reason}"],
  "ui.next.title.stop-or-keep": ["停掉或留着：{title}", "Stop or keep: {title}"],
  "ui.next.title.retry": ["重试或忽略：{kind}失败了{n}次：{what}", "Retry or dismiss: {kind} failed {n} times: {what}"],
  "ui.next.title.retryOne": ["重试或忽略：{kind}失败了{n}次：{what}", "Retry or dismiss: {kind} failed {n} time: {what}"],
  "ui.next.title.retry-task": ["重试或忽略：{id}的{kind}失败了{n}次：{what}", "Retry or dismiss: {id}: {kind} failed {n} times: {what}"],
  "ui.next.title.retry-taskOne": ["重试或忽略：{id}的{kind}失败了{n}次：{what}", "Retry or dismiss: {id}: {kind} failed {n} time: {what}"],
  "ui.next.title.door": ["检查聊天渠道：{where}：{what}没有送达", "Check the channel: {where}: {what} not delivered"],
  "ui.next.title.unanswered": ["{id}：没有人回答", "{id}: nobody answered"],
  "ui.next.title.reauthorize": ["重新授权或停止{id}：{title}", "Re-authorise or stop {id}: {title}"],
  "ui.next.title.review": ["确认或退回：{title}", "Confirm or send back: {title}"],
  "ui.next.title.choose": ["选择怎么继续：{title}", "Choose how to go on: {title}"],
  "ui.next.title.box-update": ["沙盒可以更新了", "The sandbox can be updated"],
  "ui.next.title.spend-limit": ["{who}已暂停：今天的花费上限到了", "{who} is paused: its daily spend line was reached"],
  "ui.next.title.provider-resting": ["{name}的额度用完了", "{name} is out of usage"],
  "ui.next.title.probe-paused": ["恢复或继续暂停{who}：它试图拿本机的凭据", "Resume or keep {who} paused: it reached for this machine's credentials"],
  "ui.next.title.probe": ["{who}试图拿本机的凭据", "{who} reached for this machine's credentials"],
  "ui.next.title.team-memory": ["批准或拒绝{who}想让团队记住的内容", "Approve or reject what {who} wants the team to remember"],
  "ui.next.title.team-memory-agent": ["批准或拒绝某个智能体想让团队记住的内容", "Approve or reject what an agent wants the team to remember"],
  "ui.next.title.verification": ["{who}验证了{id}：{title}", "{who} verified {id}: {title}"],
  "ui.next.title.org-review": ["你负责的一条组织知识该复核了（{id}）", "An organisation item you own is due for review ({id})"],
  "ui.next.title.org-stale": ["你负责的一条组织知识已过时：{what}被{kind}（{id}）", "An organisation item you own is stale: {what} was {kind} ({id})"],
  // An Outbox draft's kind (DRAFT_KINDS), a failure's (EXCEPTION_KINDS), and what happened to an item's evidence (EvidenceChange).
  "ui.next.title.kind.message": ["消息", "message"],
  "ui.next.title.kind.publish": ["发布内容", "publish"],
  "ui.next.title.kind.submit": ["提交内容", "submit"],
  "ui.next.title.kind.email": ["邮件", "email"],
  "ui.next.title.kind.other": ["内容", "other"],
  "ui.next.title.kind.turn": ["一轮对话", "turn"],
  "ui.next.title.kind.job": ["后台任务", "job"],
  "ui.next.title.kind.delivery": ["消息投递", "delivery"],
  "ui.next.title.kind.routine": ["例行任务", "routine"],
  "ui.next.title.kind.box": ["沙盒", "sandbox"],
  "ui.next.title.kind.reopened": ["重新打开", "reopened"],
  "ui.next.title.kind.dropped": ["撤下", "dropped"],
  "ui.next.title.kind.superseded": ["取代", "superseded"],
  "ui.next.title.kind.canceled": ["取消", "canceled"],
};
