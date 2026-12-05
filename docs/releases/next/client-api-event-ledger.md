section: Client API
inv: INV-2712
- `GET /api/v1/event-ledger` and `GET /api/v1/event-ledger/{id}` (API 1.13): each event an agent you can see received — a chat message, a call to a routine's URL, a listener's match, a routine's finding — with where it came from, its urgency, the words it arrived with, where the answer goes, every step of how it was handled and the background work it still owes. An urgent item in `/inbox` carries its event (`InboxItem.event`, `urgent`), and its notification says `urgent`.
- An urgent item now wakes your phone inside its quiet hours and when its agent has spent its daily allowance of unprompted messages. An ordinary needs-you item no longer wakes a phone once its agent's allowance for the day is spent.
