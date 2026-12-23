section: Fixed
inv: INV-3423

A request you answered no longer stays stuck when the agent replied in the conversation without updating it: once the turn that received your answer finishes, the request ends like any other, and scheduled tasks in that conversation are no longer skipped as "busy" behind it. The same goes for a long request you told to continue after it was handed back. If the turn that received your answer failed or was cut short, the request shows as stuck with the reason, instead of "answered".
