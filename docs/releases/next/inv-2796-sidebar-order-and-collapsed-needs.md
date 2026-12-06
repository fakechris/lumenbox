section: Fixed
inv: INV-2796

- Unified sidebar agent sorting on `rowOrder` (`row-order.ts`) with strict priority: agents awaiting you > agents with unread messages > most recent activity > name.
- Kept the "Needs you" indicator (`.chip-need`) visible on collapsed sidebar icons and prioritized it over unread counts.
