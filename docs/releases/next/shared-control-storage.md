section: Upgrading
inv: INV-3692
Personal installations can now explicitly adopt the shared SQLite schema with `lumenbox org-db migrate personal-sqlite`. Close the app and back up the complete home first. The existing Owner keeps their identity. Startup leaves existing storage unchanged.
