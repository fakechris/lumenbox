section: Fixed
inv: INV-2659
A goal no longer sits "active" with nothing running. A next step that could not start — a question or an approval is open in that conversation, the agent was woken too often, the task's authorisation lapsed — is now retried by itself, and after 30 minutes of waiting you are told once what the goal is waiting on.
An approval waiting in one conversation no longer holds a goal in another conversation of the same agent.
