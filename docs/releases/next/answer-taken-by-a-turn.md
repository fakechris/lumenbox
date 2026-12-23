section: Fixed
inv: INV-3423

After you answered a request and the agent replied in the conversation without updating it, the conversation is no longer held behind that request: scheduled tasks there are not skipped as "busy" any more, and a request left sitting like this is asked about after a while like any other, including a long request you told to continue after it was handed back. If the turn that received your answer failed or was cut short, the request shows as stuck with the reason, instead of "answered".
