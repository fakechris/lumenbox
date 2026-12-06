section: Security
inv: INV-2789

- Hardened `POST /api/apps/mcp/test` against SSRF: target URLs and every redirect hop are now validated through `src/egress/hard-deny.ts` (blocking loopback, cloud metadata `169.254.169.254`, private RFC1918 networks, cluster API, and host bridge names both as literals and after DNS resolution).
- `POST /api/apps/mcp/test` now enforces the same member policy and personal-sandbox checks as `POST /api/apps/mcp/save`, and never echoes raw remote response bodies on error.
