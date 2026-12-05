section: Client API
inv: INV-2709

- `/api/v1` 1.16: `Work` says where it stands in the page's own words — `stage` (the same nine stages the page shows) and `needsPerson`, `waitReason` with `waitEndsWhen` (why its work waits and what ends that), and `settled` with `settledAt` (how the newest wait on a person ended: accepted, sent back, answered, dropped, closed on delivery, or lapsed — only `accepted` is an acceptance). A phone groups work by the same stage the page does. `state`, `waitsOnMe` and `waitKind` are unchanged.
