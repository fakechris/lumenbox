<!-- doc: 133-closed-route-says-why
     title: A closed route tells the engine that held it why
     family: decision
     status: current
     updated: 2026-12-23
-->
# A closed route tells the engine that held it why

2026-12-23. A decision record (INV-3474). It narrows one rule of [docs/33](33-mcp-face.md): that
record decided that unknown, expired and wrong-token routes all answer the same 401 (its threat
table, "The endpoint", and step 3 of its build order). This one makes a single exception, for the
caller that held the route. Where the two differ, this one stands; everything else in docs/33 is
unchanged.

## 1. What went wrong

A delegated engine reaches the host's tools through a per-job route. The route can close while the
engine is still running: the work was cancelled, the agent that delegated was paused, a tool server
the route named was replaced, the lease or the ceiling ran out, the job ended. The engine's next
call got the sentence a stranger gets, "This endpoint needs an access token issued to a person."
It could only guess what had happened, and the usual guess was that its whole task was
unauthorised. The host knew the reason: the place that closes a route writes it to the log.

## 2. What the one answer was for

docs/33 gave every failure one answer so that the endpoint is no oracle for route state: a caller
probing keys or tokens learns nothing from the difference between "never existed", "closed" and
"wrong token". That purpose stands.

## 3. The decision

A caller that presents the bearer a closed route was minted with is told why it closed, in a
sentence built from the reason recorded when it closed. The answer is still a 401. Every other
caller gets the one answer, as before.

| Caller | Answer |
|---|---|
| unknown route | the one 401 |
| wrong or missing bearer, route open or closed | the one 401 |
| another delegation's bearer | the one 401 |
| the closed route's own bearer | 401 with the recorded reason |
| the closed route's own bearer, after the record is gone | the one 401 |

The record is kept where the route is closed: the route's key, a SHA-256 digest of its bearer
(never the bearer), the reason, and the time. It is in memory only, bounded in number, and dropped
once older than a route's ceiling; a restart forgets all of it. Nothing is persisted, and no
approval or permission is involved.

## 4. Why this is not the oracle

Holding the bearer is what the route's authority consisted of. A caller with it already knew the
route existed and, from the 401, that it no longer works; the reason adds why and nothing about any
other route. A caller without it cannot tell a closed route from one that never was, which the
tests assert.

## 5. What the answer says and does not say

- One sentence per recorded reason, each reason kept apart: a job that failed to start and a
  configuration file that could not be written are different sentences, and a job that ended is
  said with the status the sandbox reported for it.
- A reason with no sentence is said to be recorded without words for it. Nothing is guessed.
- No token, route key, agent or person appears in it.
- It ends with the fact that the route is closed. It makes no promise about what a later call will
  be told: after a restart, or once the record is dropped, the answer is the one 401 again.
- It opens nothing and extends nothing. A diagnosis is not a permission.

## 6. Not decided here

Whether the delegating agent should be told at the moment a route closes under a job that is still
running. Today it learns of the job's end as before, and of a route that closed earlier only from
the engine's report.
