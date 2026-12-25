section: The work panel
inv: INV-3589

- **Single model calls are kept for thirty days.** Until now the call-by-call record covered a few days on a busy installation, and older work showed only totals. The calls of a turn and the rows behind the usage page are now kept for 30 days, within 200 MB in all; older ones are still counted in every total. Change either with `AGENTBOX_DETAIL_DAYS` and `AGENTBOX_DETAIL_MAX_MB` in `config.json`. The usage page says from when single calls are available.
