section: Organisation administration
inv: INV-3001

An organisation now runs continuously by default. A Goal's budget, like the daily and per-wake spend lines, tells the admins once and the work goes on, and routines are no longer held because nobody has written to the box for a week unless their file says `when_idle: pause`. The rolling token budgets set on the host are the emergency ceiling again: off unless the operator sets one, and when reached they refuse model calls and tell the admins once. An Admin can put a single agent back on stopping lines in Settings, and `agentbox doctor` lists which lines alert and which stop.
