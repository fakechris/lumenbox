section: Fixed
inv: INV-3578
- **A webhook routine keeps its address and secret while its file cannot be read.** Opening any webhook routine used to drop the address of every other one whose skill file was unreadable or whose sandbox was away, and give it a new one later, so whatever called the old address stopped working.
- **A new routine does not inherit an old address.** Creating a routine in the app with the name of one that was deleted gives it a new address and secret; the old ones stop working. A skill file deleted and written again inside the sandbox keeps its address, because the two cannot be told apart from a file that was unreadable for a while.
