section: Fixed
inv: INV-2953

While a box update waits for work to finish ("update when idle", up to two hours), a box that stops is again reported to admins and started, instead of going unnoticed until the wait ends.
