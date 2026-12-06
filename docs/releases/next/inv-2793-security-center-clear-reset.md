section: Fixed
inv: INV-2793

- Fixed browser cookie clearing in **Settings → Permissions**: records are now removed only after the live sandbox confirms revocation, returning `503` and preserving metadata when a sandbox is offline.
- Reused `yoursOf` with roster identity (`personOf()`) in `server.ts` so members can only view and clear their own personal sandbox's browser sessions and revoke their own agents' standing grants (never shared/team sandboxes or teammates' agents).
- Recorded administration ledger acts per affected sandbox and passed the caller's identity (`by`) to `revokeStanding`; unified `POST /api/secure-store/remove` on `404` so secret existence is not leaked; added two-step confirmation for clearing browser cookies, resetting default permissions, and removing secrets.
