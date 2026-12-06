section: Fixed
inv: INV-2768

- An agent's message with files is sent even when the host cannot keep a copy of a file (a full disk, a folder it cannot write). Before, the whole message was refused and the person received nothing. The app opens the file as before; a phone lists it as unavailable, and the agent is told why.
