section: Conversations
inv: INV-2730

`browser_act` now accepts an optional `actions` array (up to 12 steps) so agents can fill multi-field forms and submit them in one turn. Each step still passes through the host policy gate and irreversible-action checks, and the batch short-circuits immediately on any failure, approval wait, or page navigation while reporting the completed prefix and latest snapshot.
