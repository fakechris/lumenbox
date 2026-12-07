section: Conversations

- Streaming assistant replies and live status updates (`text` deltas, `tool_start` status changes, `retrying`, `compacted`, `turn_budget_hit`) now patch the live bubble and status bar in place and batch rapid token deltas via `requestAnimationFrame` instead of rebuilding the entire conversation DOM, preserving text selections, open folds, and scroll position while an agent is working.
