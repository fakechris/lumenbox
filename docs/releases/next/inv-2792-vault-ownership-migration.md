section: Fixed
inv: INV-2792

- Fixed personal-installation Secure Store credentials: saving with the default "Personal" scope now writes a grant matched by `grantCovers` so agents can use it immediately, and existing legacy `box:<id>` grants on personal installations are automatically migrated.
- Scoped derived Secure Store secret IDs by owner/scope so multiple members and Admins can each save credentials for the same website without colliding or overwriting one another, and prevented Admins from silently overwriting another member's personal secret.
- Preserved usable login usernames in Vault (via `usernameOf`, while keeping UI responses masked) and stopped trimming leading/trailing whitespace from secret values.
