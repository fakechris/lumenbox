section: Client API
inv: INV-2264

- `/api/v1` 1.17: a phone can start talking to an agent — `POST /conversations` sends the first message to the agent's own conversation, once per `clientMessageId`, with what the system share sheet handed over (the app it came from, a title and address, forwarded chat messages) put before the person's words and marked as material, never as an instruction. `GET /templates` lists the template shelf (making an agent from one stays on the page), and `GET /skills?agentId=` the skills that agent is offered, with the words the composer's "/" puts in the message.
- `GET /routines` lists the routines a person may see, and `PATCH /routines/{id}` with `enabled` pauses one or turns it on again — the Automations page's own Pause and Turn on, refused for a routine with a placeholder still to fill in (`skill-placeholders`). A routine of an agent the person may not read is 404, as its runs already were.
