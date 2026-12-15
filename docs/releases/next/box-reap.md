section: Fixed
inv: INV-3169
Linux Box routine shells now reap descendants outside the original process group and require a cleanup receipt.
On macOS, stopping a job now also signals its original process group when the killed leader exits.
