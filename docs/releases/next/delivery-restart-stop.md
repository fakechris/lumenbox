section: Fixed
inv: INV-3284
A task whose agent had delivered it is no longer left in progress for good when the app stopped at the moment its agent's turn ended; it is finished when the app starts again. Stopping a task's mandate now stops its agent even when the task was already counted as done. A task counted done whose remaining work you then stop shows "Done · the rest was stopped".
