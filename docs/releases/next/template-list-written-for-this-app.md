section: Templates
inv: INV-2371

- **The template list is written for this app.** It holds eight agent templates (daily brief, researcher, meeting follow-up, copy editor, nightly code audit, mention watch, personal affairs, security operations) and six team templates (engineering, content, sales, data, product, review), each with its name and its line in Chinese and English and a field of work to narrow the list by.
- **The 56 ported templates are no longer on the list.** They are kept in `templates/legacy/` and still import by path with `agentbox template import`. An agent already made from one is unchanged.
- **A team template can carry routines.** The sales, data, product and review teams arrive with their skills and their routines; every routine arrives paused. Add them from the plus, then "From a template".
- **A template installs without its connector and says what waits.** The new agent tells you by name which routines do not run until the connector is connected in Settings → Connectors.
- **The data team only reads.** Every query passes a read-only check before it runs; a statement that writes is refused.
