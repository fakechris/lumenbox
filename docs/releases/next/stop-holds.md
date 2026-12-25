section: Fixed
inv: INV-3573

- Stop now holds until you speak again. After you stopped an agent it could start again by itself moments later: word that a colleague's part had been stopped too, a job ending or an approval arriving opened a new turn, and that turn cleared the stop. Work you stopped in a conversation now waits for your next message there; what arrives in the meantime is kept for the agent to read then. The agent's other conversations and its schedule are not affected.
- An approval you gave once and the agent had not used yet ends when you press Stop. If the agent tries the same thing later it asks again, also after a restart.
