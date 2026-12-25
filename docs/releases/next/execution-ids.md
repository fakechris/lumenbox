section: The work panel
inv: INV-3586

- Each model call's usage record now says which execution made it and what started that execution: a fork names its own id, a colleague the delegation it is answering, and both name the turn and the tool call that started them, as an engine's job already did. Two delegations to one colleague in one request are told apart. Records written before this have neither and read as not recorded; the usage page's figures are unchanged.
