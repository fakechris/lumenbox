section: Model providers
inv: INV-3604

- **Check cache reuse at the start of a turn.** Run `node scripts/cache-hits.mjs --summary` to compare builds, models and conversation types. Reported cache reads now count even when prices are unknown. A later call cannot stand in for a missing first reading. External tools also keep the same order in side conversations when their discovery order changes.
