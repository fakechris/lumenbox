section: Fixed
inv: INV-3561

- A colleague's turn that a restart cut short and the host does not pick up again (tried too often, the agent removed, its conversation started afresh, stopped by a person) now ends what it had been asked. The agent that asked is told once and decides whether to ask again, go on without it or stop; before, its request waited for an answer that was never coming. A request a person stopped is closed without being woken.
