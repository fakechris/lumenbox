section: Fixed
inv: INV-3014
Authenticated webhook requests can wait for a starting Host to recover instead of being refused as soon as they arrive. The Host only starts the routine after recovery; a full queue or an expired wait returns a retryable response.
