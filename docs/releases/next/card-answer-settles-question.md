section: Fixed
inv: INV-2387

An answer you write on an agent's card now also answers the question it asked beside it. A reply after *Reply*, or the reason you give when you send a result back, settles an `AskUser` question from the same agent in the same conversation, as a typed reply does. The question used to stay in "needs you", and when its time ran out the agent was told nobody had answered and went on with its default. Pressing a button that says nothing (accept, drop, put off) does not answer a question, and somebody else's words do not answer a question that was put to you.
