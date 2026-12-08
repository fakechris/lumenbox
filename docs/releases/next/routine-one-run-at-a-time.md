section: Fixed
inv: INV-2844

A routine no longer runs twice at once. Pressing Run now (or Retry, or calling its webhook) while the routine's own check was still being waited for started a second run beside the timed one, and when the first of the two ended the routine read as idle, so its next window started a third. The second start is now refused as already running, and the routine reads as running until its run has ended.
