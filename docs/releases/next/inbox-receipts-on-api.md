section: Client API
inv: INV-2707

- `/api/v1` 1.23: `GET /inbox/receipts?since=` lists what became of what waited on a person once it was answered or ended — an approval, a question on work, a result — with the outcome, who answered and through which door (a phone, the page, a chat, or the host when nobody did), when, and, with `chat:read`, the words they wrote and the files they handed; `GET /inbox/receipts/{id}` reads one. It is read from the records the Mac's dock reads, so a phone shows the same answer. `since` is a `/changes` position, so a receipt recorded later is never slipped in before one already read; `/changes` and `/events` carry a `receipt` record for each.
