section: Conversations
inv: INV-2386

A message you send while the agent is still busy now says "not read yet" under it, and looks quieter, until the agent takes it in: at the next point in its work where it reads what you said, or when it starts on your message as its next turn. Several such messages each say so. The mark comes from the agent's queue on the server, so it is the same after a reload and on another device, and it never appears for a message sent while the agent was idle. If the message leaves the queue without reaching the agent, the bubble says so. For the phone apps, a conversation in `/api/v1` lists these messages by id in the new optional field `unreadSentIds` (API 1.8). Chats in Feishu, DingTalk and Telegram are unchanged: those apps keep their own read marks.
