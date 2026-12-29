section: Client API
Added an opt-in `--admin-show-ip` (`RELAY_ADMIN_SHOW_IP`) flag to `@lumenopen/lumenbox-relay` to show live connection source IPs in the admin dashboard's Active Connections table. IPs stay in memory only and are never persisted to `--stats-file` or exported to Prometheus `/metrics`.
