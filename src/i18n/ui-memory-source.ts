/**
 * Withdrawing a memory source on the rebuilt Settings → Memory (INV-2352): where a line was learned, and what
 * withdrawing that place stops, asked before it is sent. No space beside a {blank} in the Chinese.
 */
export const UI_MEMORY_SOURCE: Record<string, readonly [string, string]> = {
  "ui.next.memory.source.manage": ["查看或撤回学习来源（{n}）", "Review or withdraw sources ({n})"],
  "ui.next.memory.source.from": ["学自：{from}", "Learned from: {from}"],
  "ui.next.memory.source.preview": ["预览撤回影响", "Preview withdrawal"],
  "ui.next.memory.source.selected": ["已选来源：{source}", "Selected source: {source}"],
  "ui.next.memory.source.search": ["搜索来源标识", "Search source IDs"],
  "ui.next.memory.source.noMatch": ["没有匹配的来源，请更换关键词。", "No matching sources. Try another search."],
  "ui.next.memory.source.nothing": ["从这个来源学到的记忆都已不再使用。", "Nothing live was learned from this source."],
  "ui.next.memory.source.ask": [
    "撤回来源{source}？从它学到的{own}条它自己的记忆和{shared}条与团队共享的记忆将不再使用，以后也不会再从这个来源学习：",
    "Withdraw source {source}? {own} line(s) of its own memory and {shared} line(s) it shares with its team were learned from it. They stop being used, and nothing is learned from this source again:",
  ],
  "ui.next.memory.source.stays": [
    "原来的对话仍保留在记录里；这些记忆留在列表中，标为已撤回。撤回后无法恢复。",
    "The conversation itself stays on record, and these lines stay in the list marked withdrawn. This cannot be undone.",
  ],
  "ui.next.memory.source.sure": ["确认撤回{n}条", "Withdraw {n} line(s)"],
  "ui.next.memory.source.done": ["已撤回从{source}学到的{n}条记忆。", "Withdrew {n} line(s) learned from {source}."],
};
