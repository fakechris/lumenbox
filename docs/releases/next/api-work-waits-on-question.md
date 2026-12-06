section: Fixed
inv: INV-2750

- `/api/v1`: work an agent asked you a question about now has `waitsOnMe: true` and `waitKind: "question"`, as its row on the page already said "waiting on you". The question still counts once in `GET /inbox`, and `?waitsOnMe=true` now finds the work.
