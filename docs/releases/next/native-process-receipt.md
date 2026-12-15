section: Fixed
inv: INV-3204
On macOS, a routine now reports cleanup as unconfirmed if a background child leaves its group and keeps the inherited observation pipe open. A macOS receipt covers the process group and pipe. It cannot confirm the exit of a process that leaves both or work started by another service. Linux sandbox receipts use a kernel subreaper.
