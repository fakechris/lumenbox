section: Fixed
inv: INV-3578
- **A webhook routine keeps its address and secret while its file cannot be read.** Opening any webhook routine used to drop the address of every other one whose skill file was unreadable or whose sandbox was away, and give it a new one later, so whatever called the old address stopped working. A routine you delete still cannot be started by its old address; make one with the same name again and that address works for it.
