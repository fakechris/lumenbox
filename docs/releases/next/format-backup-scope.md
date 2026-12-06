section: Upgrading
inv: INV-2772
The copy taken before a data upgrade now holds only what the upgrade changes: for home format 3, the kept files, not the whole home. Older copies of that kind are let go past the newest three (`AGENTBOX_FORMAT_BACKUP_KEEP`), never the one before the latest upgrade, and each is logged with its size before it goes; release and hand-made backups beside them are never touched. `agentbox doctor` shows what the backups directory holds and what the next upgrade would remove.
