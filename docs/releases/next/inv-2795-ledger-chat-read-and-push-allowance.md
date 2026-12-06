section: Fixed
inv: INV-2795

- Gated `/api/v1` event ledger words, `replyTo.chat`, `conversationId`, and routine run `output` / `checkSaid` / `unchanged` check reasons on the `chat:read` scope (in addition to service-token text views), and scrubbed Vault secrets from routine run outputs.
- Exempted `needs-you` wakes (approvals, questions, and inbox items) from the daily unprompted-message push allowance in `wake-rules.ts` and unified `docs/101-speaking-unprompted.md` §2 and §2.1.
