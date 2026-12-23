section: Fixed
inv: INV-3482

When you start a new request with an agent while a teammate it had asked is still working, the teammate now finishes what it was asked and its answer is kept with the earlier request. Before, the new request stopped the teammate at its next step, its answer was refused, and the earlier request waited for it indefinitely.
