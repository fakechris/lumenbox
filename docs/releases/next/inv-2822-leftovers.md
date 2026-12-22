section: Fixed
inv: INV-2822

Esc now closes an agent's edit page when nothing was changed, and closes only that page, not the work panel under it; your latest message survives compaction whole even when it states a rule; a chat channel's "credentials set" reads the same everywhere (a Telegram door needs `TELEGRAM_BOT_TOKEN`, a tailmsg door none); the Secure Store sends a password exactly as typed, refuses one of only spaces, keeps two long site addresses apart, and no longer reveals whether somebody else's secret exists; a forced box rebuild on the same image that fails is rolled back instead of being reported as leaving the old box untouched; and the API description no longer says a phone's "needs you" wake waits on the agent's daily message allowance.
