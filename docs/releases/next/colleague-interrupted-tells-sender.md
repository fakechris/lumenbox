section: Fixed
inv: INV-3483

An agent that asked a teammate for something is now told when the teammate's turn is stopped before it finishes, as it already was when that turn failed. Before, it went on waiting for an answer that could not come; if you had meanwhile counted its task as done, the conversation stayed held behind that finished task.
