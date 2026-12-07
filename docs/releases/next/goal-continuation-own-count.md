section: Fixed
inv: INV-2835

A goal's next step could be refused by the goal's own bookkeeping. Counting a continuation on the board arranged a second one behind it, and the turn that then opened was turned away as out of date. The board showed "continuation n started" again and again with no work behind it, until the goal ran out of continuations. A continuation now starts exactly one turn.
