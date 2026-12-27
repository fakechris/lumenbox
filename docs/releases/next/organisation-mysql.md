section: Upgrading
inv: INV-3687
Organisation servers can use an existing MySQL 8 database (8.0.19 or later in the 8.x series). Choose MySQL in the first-installation wizard or stop writers and run `lumenbox org-db migrate mysql <uri-file>` with a dedicated empty database. Existing installations keep their current storage.
