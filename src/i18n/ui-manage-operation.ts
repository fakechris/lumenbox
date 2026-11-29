/**
 * One past work-management operation on the rebuilt page (INV-2352): who did it, when, and what came of each item.
 * No space beside a {blank} in the Chinese.
 */
export const UI_MANAGE_OPERATION: Record<string, readonly [string, string]> = {
  "ui.next.manage.op.open": ["看这次改了什么", "See what it changed"],
  "ui.next.manage.op.title": ["一次批量处置的记录", "What one bulk change did"],
  "ui.next.manage.op.when": ["由{by}于{when}执行", "Done by {by}, {when}"],
  "ui.next.manage.op.done": ["{total}项全部已确认生效。", "Every item is confirmed ({total} in all)."],
  "ui.next.manage.op.unfinished": ["{total}项中有{n}项没有得到确认。", "{n} of {total} items are not confirmed."],
  "ui.next.manage.op.noResult": ["没有记下结果", "No result recorded"],
  "ui.next.manage.op.past": ["过去的批量处置", "Past operations"],
  "ui.next.manage.op.pastHide": ["收起过去的批量处置", "Hide past operations"],
  "ui.next.manage.op.pastNone": ["你还没有做过批量处置。", "You have not made a bulk change yet."],
  "ui.next.manage.op.close": ["关闭", "Close"],
};
