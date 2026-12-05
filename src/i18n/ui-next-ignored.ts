/**
 * What happens if the person does nothing (INV-2738, docs/121 §4): the line every item under "Needs you" carries, and the default
 * an item only to read states. One key per `IgnoredCode` (host/attention.ts), whose English the client API carries as `ifIgnored`.
 */
export const UI_NEXT_IGNORED: Record<string, readonly [string, string]> = {
  "ui.next.ignored.refused-at": ["不处理的话，{at}自动拒绝。", "It is refused automatically at {at}."],
  "ui.next.ignored.fallback": ["{at}前没有回答，就按“{value}”办。", "With no answer by {at} it goes with: {value}."],
  "ui.next.ignored.agent-decides": ["{at}前没有回答，{who}会自己决定，并告诉你选了哪个。", "With no answer by {at}, {who} decides and says which way."],
  "ui.next.ignored.secret-waits": ["{who}先不用它继续；你保存之前什么都不会存下。", "{who} goes on without it; nothing is saved until you do."],
  "ui.next.ignored.work-waits": ["你回答之前，这件事一直停着。", "The work stays stopped until you answer."],
  "ui.next.ignored.stays-stopped": ["它一直停着；不会凭旧的授权继续。", "It stays stopped; nothing runs on the old authority."],
  "ui.next.ignored.review-lapses": ["{at}未经验收自动结束，不算你验收过。", "It closes unreviewed at {at}, not counted as accepted."],
  "ui.next.ignored.review-waits": ["别的工作在等它，所以它一直等你的话。", "Other work waits on it, so it waits for your word."],
  "ui.next.ignored.routine-stays": ["这个例行任务一直暂停；别的不受影响。", "The routine stays paused; nothing else is affected."],
  "ui.next.ignored.routine-skips": ["在这之前，它的每个时段都会被跳过。", "Its windows keep being skipped until that changes."],
  "ui.next.ignored.failure-stays": ["它一直是失败状态；不会自动重试。", "It stays failed; nothing retries it."],
  "ui.next.ignored.held": ["这个对话一直被占着，那里的例行任务继续被跳过。", "The conversation stays held and its routines keep being skipped."],
  "ui.next.ignored.undelivered": ["这条消息一直待发。", "The message stays pending."],
  "ui.next.ignored.agent-paused": ["{who}一直暂停。", "{who} stays paused."],
  "ui.next.ignored.not-remembered": ["你批准之前，不会记下来。", "Nothing is remembered until you approve it."],
  "ui.next.ignored.closes-at": ["不管它的话，{at}关闭。", "It closes at {at}."],
  "ui.next.ignored.archived-at": ["不管它的话，{at}归档。", "It is archived at {at}."],
  "ui.next.ignored.stays-open": ["不管它的话，它保持原样。", "It stays open as it is."],
  "ui.next.ignored.goes-on": ["什么都不会变；工作照常继续。", "Nothing changes; the work goes on."],
  "ui.next.ignored.chain-stopped": ["它们一直停着；别的不受影响。", "They stay stopped; nothing else is affected."],
  "ui.next.ignored.marked-stale": ["智能体看到它时，一直标着“已过时”。", "Agents keep seeing it marked stale."],
  "ui.next.ignored.box-stays": ["沙盒继续用现在的镜像运行。", "The sandbox keeps running its current image."],
  "ui.next.ignored.resumes-tomorrow": ["明天它会自己恢复。", "It resumes tomorrow by itself."],
  "ui.next.ignored.waits-until": ["用它的智能体都等到{at}。", "Every agent on it waits until {at}."],
  "ui.next.ignored.nothing": ["不会再发生什么。", "Nothing more happens."],
  "ui.next.inbox.toRead": ["供你知道", "For your information"],
  "ui.next.side.toRead": ["{n}条供你知道", "{n} to read"],
};
