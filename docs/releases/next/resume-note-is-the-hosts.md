section: Fixed
inv: INV-2677
Resuming a paused agent no longer puts a message in the conversation as though you had typed it: the note LumenBox writes the agent when it resumes, and the one it writes when a goal continues, were drawn as your bubble with their `<host_notification>` markup showing. They are the host's, and the conversation shows no bubble for them; the earlier page files them under host context, and a phone reads them as a notice, not as a message from you. What the agent is sent is unchanged.
