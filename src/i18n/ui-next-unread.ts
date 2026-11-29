/** A message the agent has not taken in yet (INV-2386): what its bubble says until a turn takes it, and if the queue let it go. */
export const UI_NEXT_UNREAD: Record<string, readonly [string, string]> = {
  "ui.next.chat.notReadYet": ["还没读到", "Not read yet"],
  "ui.next.chat.notReadYetBusy": ["还没读到 · 等{name}做完这一步再看", "Not read yet · {name} will read it after this step"],
  "ui.next.chat.notDelivered": ["{name}没有收到这条", "{name} did not get this"],
};
