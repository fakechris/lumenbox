section: Security
inv: INV-2731

Added opt-in single-site browser session import and one-click revoke (`GET /api/browser-sessions`, `POST /api/browser-sessions/import`, `POST /api/browser-sessions/revoke`) backed by boxd CDP handlers. Cookies are strictly filtered to the chosen domain on both host and boxd, never written to metadata, logs, or transcripts, and can be cleared per domain at any time without mounting a personal browser profile.
