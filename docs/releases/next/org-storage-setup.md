section: Upgrading
inv: INV-3644
On a new organisation server, run `lumenbox org-db setup` to choose SQLite, a local PostgreSQL container or an existing PostgreSQL instance. Only the local container option starts Docker Compose. Existing installations keep their current storage and schema. The npm CLI now includes the PostgreSQL worker.
