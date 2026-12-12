section: Fixed

An agent that left out one field of a tool call, such as asking a question without naming what it would do by default, no longer fails the whole turn with a message telling you to check the model's wire protocol setting. The call is refused, the agent is told which field it left out, and it carries on. Only tool calls whose arguments arrive completely empty, which is what a wrong wire protocol setting produces, still stop the turn with that message. A question an agent asks you now always says what it will do if you move on without answering.
