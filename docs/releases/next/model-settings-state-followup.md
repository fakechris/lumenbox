section: Fixed
inv: INV-3358

- Model settings now deduplicate concurrent initial loads, isolate draft resets per form using edit revisions so switching providers right after saving preserves the new draft, apply refreshed model lists onto newly replaced config snapshots, track completed regional key migrations (`migrations`) separately from shell-exported variables so hot-saved global keys take effect immediately without re-migrating removed keys, and resolve per-provider saved overrides consistently for agent overrides and fallback runtimes.
