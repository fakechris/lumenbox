section: Fixed
inv: INV-2638

An answer in a group chat is now sent as soon as its own turn ends. It used to wait until no agent anywhere had a turn running, so a routine or a long job in another conversation held it back, and when the installation stayed busy the question could end with "Agents did not settle" instead of its answer. The same holds for a routine's report to a chat, the reply a waiting webhook returns and an answer to a question on a work item.
