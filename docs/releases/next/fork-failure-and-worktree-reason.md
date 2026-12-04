section: Fixed
inv: INV-2692
- A fork whose work was continued after a pause, a steer or a restart of the host and then failed is reported as failed: the agent that started it is told once, with the error and what the fork had said so far, and the fork's record says the same. It used to arrive as a fork that "said nothing". A fork that fails on its first run now carries what it had said too.
- A fork's record keeps whether its worktree was cleaned and why not, however long the path is. With a long path — a deep project folder, a macOS temporary directory — the reason at the end was cut off (INV-2691).
