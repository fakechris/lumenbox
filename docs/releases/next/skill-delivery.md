section: Fixed
inv: INV-3102

Scheduled skills keep their chosen tools and sender. Host delivery is offered only when requested. A signed-in owner can grant a declared destination in Automations without sending anything. Distinct messages stay separate in the Outbox, and unconfirmed deliveries remain visible after approval. Waiting for approval no longer extends a slowdown caused by earlier execution failures.
