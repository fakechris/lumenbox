/** One session in the middle of the page (INV-3299): what its pages and the tabs beside them say. */
export const UI_NEXT_SESSION: Record<string, readonly [string, string]> = {
  "ui.next.session.backgroundNote": ["这是一件后台工作的记录。要它接着做别的，请在派出它的会话里说。", "This is the record of a background run. To have more done, say so in the conversation it came from."],
  "ui.next.screen.routines": ["定时任务", "Timed tasks"],
  "ui.next.screen.out": ["派出的工作", "Sent out"],
  "ui.next.screen.routinesHint": ["点一个定时任务看它跑过的每一次；点某一次，在中间打开。想改时间或内容，跟{name}说。", "Open a timed task to see each time it ran; open a run to read it in the middle. To change when it runs or what it does, tell {name}."],
  "ui.next.screen.routineOn": ["启用{name}", "Turn on {name}"],
  "ui.next.screen.routineOff": ["停用{name}", "Turn off {name}"],
  "ui.next.screen.outNone": ["它没有派出去的工作。", "It has sent no work out."],
  "ui.next.screen.outFrom": ["来自{talk}", "from {talk}"],
  "ui.next.screen.ofSession": ["这个会话的", "This conversation's"],
  "ui.next.screen.allFiles": ["全部文件", "All files"],
};
