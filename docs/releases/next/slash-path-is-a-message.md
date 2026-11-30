section: Fixed
inv: INV-2490

- A path you type at the start of a message, such as `/root/aimdr_0.2.0_linux_amd64`, no longer opens the skill menu: the menu appears only for `/` and one word (`/sum`), and only when a skill matches — "No skill matches" is gone. The menu closes when the message is sent, the box is cleared, the box loses focus or you press Esc (Esc closes the menu first, then the "Replying to" mark, then stops the agent). A message that starts with `/` but is not exactly a command is sent as you wrote it, from the page and from chats alike: `/stop` stops, `/stop/x` is a message.
