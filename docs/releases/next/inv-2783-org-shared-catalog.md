section: Organisation administration
inv: INV-2783

- Added a dual-track organisation shared catalog for MCP servers and skills: **Org required** items activate automatically across member sandboxes, while **Shared catalog** items contributed by colleagues stay opt-in until each member enables them.
- Member submissions automatically strip personal tokens, auth headers, and secret environment variables into placeholder slots (`{{SECRET:...}}`) and run a persistence check against volatile paths (`/tmp`, `/var/tmp`, `/dev/shm`) before publishing or entering the Admin review queue.
- Admins can review pending submissions (approve to Shared, promote to Required, or reject) and optionally enable direct member publishing to the opt-in Shared catalog in **Settings → Organisation**.
