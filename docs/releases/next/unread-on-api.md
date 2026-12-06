section: Client API
inv: INV-2708

- `/api/v1` 1.24: an `Agent` says how much is unread with it (`unreadCount`) and in which conversations (`unreadIn`), and a `Conversation` says whether it has unread, how much, when it last moved and when you last looked, and who said the latest thing in it (`latest`: in `Message`'s terms, with one line saying what it was and never its words). `POST /conversations/{id}/read` marks it read. The count is the one the Mac's sidebar shows, from the same record, so a conversation read on the Mac reads 0 on your phone and the other way round.
- Unread is now each person's own, on the Mac too: when somebody else in the sandbox opens a conversation, it no longer clears your count. A service token is nobody's reader and is told no unread.
