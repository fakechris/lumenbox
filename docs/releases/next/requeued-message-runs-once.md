section: Fixed
inv: INV-3511

A message that was being queued again when LumenBox stopped could be run twice, once after each of the next two starts. It now runs once.
