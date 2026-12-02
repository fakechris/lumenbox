section: Fixed
inv: INV-2616

Fork handoffs now retain the complete original request and attachment paths through child prompts and replay. Stopping a background fork releases the parent wait and returns the cancellation outcome to the parent conversation.
