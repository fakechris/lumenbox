section: Fixed
inv: INV-2872

When a model provider drops the connection in the middle of an answer and reports an internal error ("Upstream stream ended without a terminal response event"), the turn is now tried again by itself, like any other dropped connection, instead of failing and leaving you to send the message again.
