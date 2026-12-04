/**
 * What a quiet task's row under "Needs you" says (INV-527): carry on or close it — and, when silence archives it, that it
 * will be and when (INV-2680), as the nudge in a chat says.
 */
export const UI_NEXT_AGEING: Record<string, readonly [string, string]> = {
  "ui.next.inbox.nudged": ["这件事一周没有动静了：让它继续，还是结束它？", "Nothing has moved on this for a week: carry on, or close it?"],
  "ui.next.inbox.nudgedArchive": ["这件事没有动静了：让它继续，还是结束它？没有回答的话，它会在{when}被归档。", "Nothing has moved on this: carry on, or close it? With no answer it is archived on {when}."],
};
