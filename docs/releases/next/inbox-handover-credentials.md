section: Client API
inv: INV-2880

The inbox (`GET /inbox`, and the notifications that follow it) has two new kinds: `handover`, a desktop an agent handed to the person and is waiting to be handed back, and `credentials`, work stopped before it started for credentials the vault lacks. Both are decisions, say what silence does (`ifIgnored`), and are answered on the page (`open-on-page`); a `handover` names its agent, a `credentials` item the work (`workId`) and its agent. `kind` is an open set, so a client that does not know them shows them as any other item. API revision 1.28.
