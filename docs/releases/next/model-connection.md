section: Fixed
inv: INV-2823, INV-2824, INV-2826

- When the connection to the model times out, the turn is tried again. If it still cannot connect, the conversation shows one line asking you to send the same message again. That line stays after a refresh, and it is not written as something the agent said. If the turn had not used a tool, the message you send next is not held behind it.
- A sandbox that stops answering shows that it cannot be reached, with a mark, on the sandbox list and on that sandbox. The same failure is not repeated in the chat.
